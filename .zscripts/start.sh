#!/bin/sh

set -e

# 获取脚本所在目录
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BUILD_DIR="$SCRIPT_DIR"

# 存储所有子进程的 PID
pids=""

# 清理函数：优雅关闭所有服务
cleanup() {
    echo ""
    echo "🛑 正在关闭所有服务..."
    
    # 发送 SIGTERM 信号给所有子进程
    for pid in $pids; do
        if kill -0 "$pid" 2>/dev/null; then
            service_name=$(ps -p "$pid" -o comm= 2>/dev/null || echo "unknown")
            echo "   关闭进程 $pid ($service_name)..."
            kill -TERM "$pid" 2>/dev/null
        fi
    done
    
    # 等待所有进程退出（最多等待 5 秒）
    sleep 1
    for pid in $pids; do
        if kill -0 "$pid" 2>/dev/null; then
            # 如果还在运行，等待最多 4 秒
            timeout=4
            while [ $timeout -gt 0 ] && kill -0 "$pid" 2>/dev/null; do
                sleep 1
                timeout=$((timeout - 1))
            done
            # 如果仍然在运行，强制关闭
            if kill -0 "$pid" 2>/dev/null; then
                echo "   强制关闭进程 $pid..."
                kill -KILL "$pid" 2>/dev/null
            fi
        fi
    done
    
    echo "✅ 所有服务已关闭"
    exit 0
}

echo "🚀 开始启动所有服务..."
echo ""

# 切换到构建目录
cd "$BUILD_DIR" || exit 1

ls -lah

# Python 依赖在构建阶段安装进部署产物，不复用 Sandbox 的 /home/z/.venv。
# Next.js 及其启动的子进程都会继承这组路径。
if [ -d "/app/python-runtime/site-packages" ]; then
    export PYTHONPATH="/app/python-runtime/site-packages:/app/next-service-dist${PYTHONPATH:+:$PYTHONPATH}"
    export PATH="/app/python-runtime/site-packages/bin:$PATH"
    export PYTHONDONTWRITEBYTECODE=1
    export PYTHONUNBUFFERED=1
    echo "🐍 已启用部署包内 Python runtime: $(python --version 2>&1)"
fi

# 启动 Next.js 服务器
if [ -f "./next-service-dist/server.js" ]; then
    echo "🚀 启动 Next.js 服务器..."
    cd next-service-dist/ || exit 1
    
    # Set runtime environment. Supabase/Postgres connection settings are
    # supplied through the deployment environment and are never bundled.
    export NODE_ENV=production
    export PORT="${PORT:-3000}"
    # Container platforms commonly predefine HOSTNAME; do not accidentally bind
    # Next.js to the container name. Allow an explicit FLOWPILOT_HOSTNAME override.
    export HOSTNAME="${LAYLAFLOW_HOSTNAME:-${FLOWPILOT_HOSTNAME:-127.0.0.1}}"

    if [ -z "${NEXT_PUBLIC_SUPABASE_URL:-}" ] || [ -z "${SUPABASE_SERVICE_ROLE_KEY:-}" ]; then
        echo "❌ Missing Supabase production environment configuration"
        exit 1
    fi
    
    # Start the Next.js server.
    bun server.js &
    NEXT_PID=$!
    pids="$NEXT_PID"

    # The web process defaults to localhost; Caddy is the public ingress.
    # Set FLOWPILOT_HOSTNAME explicitly only when the deployment platform provides a private network boundary.

    # Start the durable BullMQ execution worker alongside the web process.
    # Production rejects the in-memory queue, so REDIS_URL is mandatory.
    if [ -z "${REDIS_URL:-}" ]; then
        echo "❌ REDIS_URL is required for production workflow execution"
        kill -TERM "$NEXT_PID" 2>/dev/null || true
        exit 1
    fi
    if [ -f "./worker.js" ]; then
        echo "🚀 Starting LaylaFlow execution worker..."
        bun worker.js &
        WORKER_PID=$!
        pids="$pids $WORKER_PID"
    else
        echo "❌ Worker bundle not found: ./worker.js"
        kill -TERM "$NEXT_PID" 2>/dev/null || true
        exit 1
    fi
    sleep 1
    if ! kill -0 "$WORKER_PID" 2>/dev/null; then
        echo "❌ LaylaFlow execution worker failed to start"
        kill -TERM "$NEXT_PID" 2>/dev/null || true
        exit 1
    else
        echo "✅ LaylaFlow execution worker started (PID: $WORKER_PID)"
    fi
    
    # 等待一小段时间检查进程是否成功启动
    sleep 1
    if ! kill -0 "$NEXT_PID" 2>/dev/null; then
        echo "❌ Next.js 服务器启动失败"
        exit 1
    else
        echo "✅ Next.js 服务器已启动 (PID: $NEXT_PID, Port: $PORT)"
    fi
    
    cd ../
else
    echo "❌ Next.js server bundle not found: ./next-service-dist/server.js"
    exit 1
fi

# 启动 mini-services
if [ -f "./mini-services-start.sh" ]; then
    echo "🚀 启动 mini-services..."
    
    # 运行启动脚本（从根目录运行，脚本内部会处理 mini-services-dist 目录）
    sh ./mini-services-start.sh &
    MINI_PID=$!
    pids="$pids $MINI_PID"
    
    # 等待一小段时间检查进程是否成功启动
    sleep 1
    if ! kill -0 "$MINI_PID" 2>/dev/null; then
        echo "⚠️  mini-services 可能启动失败，但继续运行..."
    else
        echo "✅ mini-services 已启动 (PID: $MINI_PID)"
    fi
elif [ -d "./mini-services-dist" ]; then
    echo "⚠️  未找到 mini-services 启动脚本，但目录存在"
else
    echo "ℹ️  mini-services 目录不存在，跳过"
fi

# 启动 Caddy（如果存在 Caddyfile）
echo "🚀 启动 Caddy..."

# Start Caddy under this supervisor so web/worker/caddy failures terminate the container.
caddy run --config Caddyfile --adapter caddyfile &
CADDY_PID=$!
pids="$pids $CADDY_PID"
sleep 1
if ! kill -0 "$CADDY_PID" 2>/dev/null; then
    echo "❌ Caddy failed to start"
    cleanup
fi

echo "✅ Caddy started (PID: $CADDY_PID)"
echo ""
echo "🎉 All LaylaFlow services started"
echo ""

# Keep the supervisor alive and fail the container if any required service dies.
while :; do
    for pid in $pids; do
        if ! kill -0 "$pid" 2>/dev/null; then
            echo "❌ Required service exited (PID: $pid); shutting down deployment"
            cleanup
        fi
    done
    sleep 2
done
