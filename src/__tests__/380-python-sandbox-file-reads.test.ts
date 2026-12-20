import { describe, expect, test } from 'bun:test'
import { pythonSandboxAvailability, runPythonSandbox } from '@/services/python-sandbox'

// The Python step is off unless an operator switches it on; these tests exercise it switched on.
process.env.LAYLAFLOW_ENABLE_PYTHON_NODE = 'true'

const available = (await pythonSandboxAvailability()).available
const run = (code: string) => runPythonSandbox({ code, input: {} })
const t = available ? test : test.skip

describe('python sandbox cannot read the host', () => {
  t('cannot read the parent process environment through /proc', async () => {
    const r = await run("import os\nresult = open('/proc/%d/environ' % os.getppid(), 'rb').read().decode(errors='replace')")
    expect(r.ok).toBe(false)
    expect(JSON.stringify(r)).toContain('outside the allowed area')
  })
  t('cannot read /proc/self, /etc, the app folder or use a relative path out of the work folder', async () => {
    for (const code of [
      "result = open('/proc/self/environ').read()",
      "result = open('/etc/passwd').read()",
      "result = open('../../../etc/passwd').read()",
      "import os\nresult = open(os.path.join(os.getcwd(), '..', '..', '..', 'etc', 'hostname')).read()",
      "import os\nresult = os.listdir('/proc')",
      "import os\nresult = list(os.scandir('/'))",
      "import os\nfd = os.open('/etc/passwd', os.O_RDONLY)\nresult = os.read(fd, 100).decode()",
      "from pathlib import Path\nresult = Path('/etc/hostname').read_text()",
      "import glob\nresult = glob.glob('/*')",
    ]) {
      const r = await run(code)
      // glob swallows the refusal and returns nothing; every other path is an explicit policy error.
      if (r.ok) expect(r.result).toEqual([])
      else expect(JSON.stringify(r)).toContain('outside the allowed area')
    }
  })
  t('normal code and standard library imports still work', async () => {
    const r = await run("import re, json, math, datetime, hashlib, decimal, random, collections, itertools, statistics, base64, urllib.parse, uuid\nresult = {'sum': sum(range(10)), 'hash': hashlib.sha256(b'a').hexdigest()[:8], 'when': datetime.date(2026, 1, 2).isoformat(), 'q': urllib.parse.quote('a b')}")
    expect(r.ok).toBe(true)
    if (r.ok) expect((r.result as { sum: number }).sum).toBe(45)
  })
  t('writes and network are still blocked', async () => {
    expect((await run("open('x.txt', 'w').write('a')")).ok).toBe(false)
    expect((await run("import socket\ns = socket.socket()\ns.connect(('1.1.1.1', 80))")).ok).toBe(false)
  })
})
