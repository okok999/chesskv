// Zero-copy fallback when Android WebView serves .wasm without application/wasm MIME
if (typeof WebAssembly !== 'undefined' && WebAssembly.instantiateStreaming) {
  const orig = WebAssembly.instantiateStreaming.bind(WebAssembly);
  WebAssembly.instantiateStreaming = async (respPromise, imports) => {
    const resp = await respPromise;
    const ct = (resp.headers && resp.headers.get('content-type')) || '';
    if (ct.includes('application/wasm')) return orig(resp, imports);
    const buf = await resp.arrayBuffer();
    return WebAssembly.instantiate(buf, imports);
  };
}
importScripts('./stockfish-19-single.js');
