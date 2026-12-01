// Runs Ace's Python code with Pyodide, off the main thread so the chat stays responsive.
const PYODIDE_URL = self.PYODIDE_URL || 'https://cdn.jsdelivr.net/pyodide/v0.26.4/full/';
let ready = null;

function load() {
  if (!ready) {
    ready = (async () => {
      importScripts(PYODIDE_URL + 'pyodide.js');
      const py = await self.loadPyodide({ indexURL: PYODIDE_URL });
      await py.runPythonAsync(`
import sys, io, base64, warnings
warnings.filterwarnings('ignore', category=DeprecationWarning)
_ace_imgs = []
def _ace_flush_figures():
    import matplotlib.pyplot as plt
    for num in plt.get_fignums():
        fig = plt.figure(num)
        buf = io.BytesIO()
        fig.savefig(buf, format='png', dpi=110, bbox_inches='tight')
        _ace_imgs.append(base64.b64encode(buf.getvalue()).decode())
    plt.close('all')
def _ace_setup_matplotlib():
    import matplotlib
    matplotlib.use('AGG')
    import matplotlib.pyplot as plt
    plt.show = lambda *a, **k: _ace_flush_figures()
`);
      return py;
    })();
    ready.catch(() => { ready = null; });   // allow a retry after a failed download
  }
  return ready;
}

self.onmessage = async (e) => {
  const { id, code } = e.data;
  const out = [];
  const t0 = performance.now();
  const first = !ready;
  try {
    if (first) self.postMessage({ id, status: 'loading' });
    const py = await load();
    py.setStdout({ batched: (s) => out.push(s + '\n') });
    py.setStderr({ batched: (s) => out.push(s + '\n') });
    await py.loadPackagesFromImports(code, { messageCallback: () => {}, errorCallback: () => {} });
    py.runPython('_ace_imgs.clear()');
    if (/matplotlib|pyplot/.test(code)) py.runPython('_ace_setup_matplotlib()');
    let result = await py.runPythonAsync(code);
    if (/matplotlib|pyplot/.test(code)) py.runPython('_ace_flush_figures()');
    let resultText = '';
    if (result !== undefined && result !== null) {
      try { resultText = String(result.toString ? result.toString() : result); } catch { resultText = String(result); }
      if (result && result.destroy) result.destroy();
    }
    const images = py.globals.get('_ace_imgs').toJs();
    self.postMessage({ id, ok: true, output: out.join(''), result: resultText, images: Array.from(images), ms: performance.now() - t0 });
  } catch (err) {
    let msg = String(err && err.message || err);
    const at = msg.indexOf('  File "<exec>"');   // drop Pyodide's own frames, keep the user's part of the traceback
    if (at > 0) msg = 'Traceback (most recent call last):\n' + msg.slice(at);
    self.postMessage({ id, ok: false, output: out.join(''), error: msg.trim(), ms: performance.now() - t0 });
  }
};
