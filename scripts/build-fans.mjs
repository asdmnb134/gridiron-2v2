// Builds the low-poly crowd models from the player model:
//   public/assets/fan-hi.glb  (lower bowl)   and   public/assets/fan-lo.glb  (upper deck)
// Same body as the players, minus the helmet, face mask, chin strap, studs, socks and fine
// details, decimated with meshoptimizer. Textures are dropped (fans are tinted per instance).
// Run: node scripts/build-fans.mjs   (part of `npm run assets`)
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { weld, prune, simplifyPrimitive } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';

const SRC = 'public/assets/player.glb';
const KEEP = /^(Jordan \| anatomical body|afro01|male_casualsuit04|shoes06)$/;

// target triangles per part
const LODS = {
  'fan-hi': { 'Jordan | anatomical body': 320, afro01: 60, top: 90, bottom: 60, shoes06: 40 },
  'fan-lo': { 'Jordan | anatomical body': 110, afro01: 20, top: 30, bottom: 24, shoes06: 14 },
};

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
await MeshoptSimplifier.ready;

for (const [name, targets] of Object.entries(LODS)) {
  const doc = await io.read(SRC);
  const root = doc.getRoot();
  for (const node of root.listNodes()) {
    if (node.getMesh() && !KEEP.test(node.getName())) node.setMesh(null);
  }
  // positions only: lets the welder merge UV seams so the simplifier can collapse freely
  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      for (const sem of prim.listSemantics()) if (sem !== 'POSITION') prim.setAttribute(sem, null);
    }
  }
  for (const mat of root.listMaterials()) {
    mat.setBaseColorTexture(null).setNormalTexture(null).setMetallicRoughnessTexture(null)
      .setOcclusionTexture(null).setEmissiveTexture(null);
  }
  await doc.transform(weld(), prune());
  let total = 0;
  for (const node of root.listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    for (const prim of mesh.listPrimitives()) {
      const mat = prim.getMaterial()?.getName() || '';
      const key = node.getName() === 'male_casualsuit04' ? (/top$/.test(mat) ? 'top' : 'bottom') : node.getName();
      const tris = prim.getIndices().getCount() / 3;
      const ratio = Math.min(1, (targets[key] ?? 50) / tris);
      simplifyPrimitive(prim, { simplifier: MeshoptSimplifier, ratio, error: 0.5, lockBorder: false });
      const after = prim.getIndices().getCount() / 3;
      total += after;
      console.log(`${name}  ${key.padEnd(28)} ${String(tris).padStart(6)} -> ${after}`);
    }
  }
  await doc.transform(prune());
  await io.write(`public/assets/${name}.glb`, doc);
  console.log(`${name}: ${total} triangles\n`);
}
