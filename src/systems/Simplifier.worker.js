import { MeshoptSimplifier } from 'meshoptimizer/simplifier';

// Worker de boot (perfil lite): solda por posição → simplifica a forma (erro absoluto 3 mm) → recria normais com
// vinco (30°). Tudo em arrays tipados com hash numérico: nada de chaves de texto (o mergeVertices do three é lento).
// Encerrar o worker no fim do bake libera o heap WASM e os buffers.
const COS_CREASE = Math.cos(Math.PI / 6);

function weld(indices, positions, q) {
  const n = positions.length / 3, remap = new Uint32Array(n), out = [];
  const table = new Map();
  let count = 0;
  for (let i = 0; i < n; i++) {
    const x = Math.round(positions[i * 3] / q), y = Math.round(positions[i * 3 + 1] / q), z = Math.round(positions[i * 3 + 2] / q);
    const h = ((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) | 0;
    let bucket = table.get(h), found = -1;
    if (bucket) for (const j of bucket) if (out[j * 3] === x && out[j * 3 + 1] === y && out[j * 3 + 2] === z) { found = j; break; }
    if (found < 0) { found = count++; out.push(x, y, z); if (bucket) bucket.push(found); else table.set(h, [found]); }
    remap[i] = found;
  }
  const pos = new Float32Array(count * 3);
  for (let i = 0; i < n; i++) { const j = remap[i]; pos[j * 3] = positions[i * 3]; pos[j * 3 + 1] = positions[i * 3 + 1]; pos[j * 3 + 2] = positions[i * 3 + 2]; }
  const idx = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i++) idx[i] = remap[indices[i]];
  return { idx, pos };
}

function creased(indices, pos) {
  const nv = pos.length / 3, nf = indices.length / 3;
  const fn = new Float32Array(nf * 3);
  for (let f = 0; f < nf; f++) {
    const a = indices[f * 3] * 3, b = indices[f * 3 + 1] * 3, c = indices[f * 3 + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.hypot(x, y, z) || 1;
    fn[f * 3] = x / l; fn[f * 3 + 1] = y / l; fn[f * 3 + 2] = z / l;
  }
  // faces incidentes por vértice (CSR)
  const start = new Uint32Array(nv + 1);
  for (let i = 0; i < indices.length; i++) start[indices[i] + 1]++;
  for (let v = 0; v < nv; v++) start[v + 1] += start[v];
  const fill = start.slice(0, nv), inc = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i++) inc[fill[indices[i]]++] = (i / 3) | 0;
  // por vértice: agrupa as faces incidentes por normal (vinco de 30°) → um vértice de saída por GRUPO, compartilhado
  const outPos = [], outNor = [], outIdx = new Uint32Array(indices.length), cornerOut = new Int32Array(indices.length).fill(-1);
  const gx = [], gy = [], gz = [], gOut = [], members = [];
  for (let v = 0; v < nv; v++) {
    gx.length = gy.length = gz.length = gOut.length = 0; members.length = 0;
    for (let k = start[v]; k < start[v + 1]; k++) {
      const f = inc[k], nx = fn[f * 3], ny = fn[f * 3 + 1], nz = fn[f * 3 + 2];
      let best = -1;
      for (let j = 0; j < gx.length; j++) {
        const l = Math.hypot(gx[j], gy[j], gz[j]) || 1;
        if ((gx[j] * nx + gy[j] * ny + gz[j] * nz) / l >= COS_CREASE) { best = j; break; }
      }
      if (best < 0) { best = gx.length; gx.push(0); gy.push(0); gz.push(0); }
      gx[best] += nx; gy[best] += ny; gz[best] += nz; members.push(f, best);
    }
    for (let j = 0; j < gx.length; j++) {
      const l = Math.hypot(gx[j], gy[j], gz[j]) || 1;
      gOut[j] = outPos.length / 3; outPos.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]); outNor.push(gx[j] / l, gy[j] / l, gz[j] / l);
    }
    for (let m = 0; m < members.length; m += 2) {
      const f = members[m], out = gOut[members[m + 1]];
      for (let c = 0; c < 3; c++) if (indices[f * 3 + c] === v) outIdx[f * 3 + c] = out;
    }
  }
  return { positions: new Float32Array(outPos), normals: new Float32Array(outNor), indices: outIdx };
}

self.onmessage = async ({ data }) => {
  try {
    await MeshoptSimplifier.ready;
    const { idx, pos } = weld(data.indices, data.positions, 1e-4);
    const maxError = data.maxError ?? 0.003;   // 3 mm padrão; o STEP do Minuano usa 8 mm (userData.liteError)
    const target = Math.floor(idx.length * (maxError > 0.004 ? 0.1 : 0.2) / 3) * 3;
    const [simplified, error] = MeshoptSimplifier.simplify(idx, pos, 3, target, maxError, ['ErrorAbsolute']);
    if (simplified.length >= data.indices.length * 0.9) { self.postMessage({ id: data.id, skip: true, error }); return; }
    const [remap, total] = MeshoptSimplifier.compactMesh(simplified);
    const compact = new Float32Array(total * 3);
    for (let i = 0; i < remap.length; i++) if (remap[i] !== 0xffffffff) { const j = remap[i]; compact[j * 3] = pos[i * 3]; compact[j * 3 + 1] = pos[i * 3 + 1]; compact[j * 3 + 2] = pos[i * 3 + 2]; }
    const r = creased(simplified, compact);
    self.postMessage({ id: data.id, error, ...r }, [r.positions.buffer, r.normals.buffer, r.indices.buffer]);
  } catch (error) { self.postMessage({ id: data.id, errorMessage: String(error) }); }
};
