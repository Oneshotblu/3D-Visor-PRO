// Classic worker that converts STEP / IGES / BREP files to meshes with OpenCascade (occt-import-js).
importScripts('occt-import-js.js');

let occtPromise = null;
function getOcct() {
  if (!occtPromise) {
    occtPromise = occtimportjs({
      locateFile: function (path) {
        return path;
      },
    });
  }
  return occtPromise;
}

onmessage = async function (ev) {
  const { id, format, buffer, params } = ev.data;
  try {
    const occt = await getOcct();
    const result = occt.ReadFile(format, new Uint8Array(buffer), params || null);
    postMessage({ id, ok: true, result });
  } catch (err) {
    postMessage({ id, ok: false, error: String((err && err.message) || err) });
  }
};
