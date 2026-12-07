import * as THREE from 'three';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { ApiError } from '../api/platformTypes';
import type { BracketDims } from '../api/mock/bracket';
import type { ExportFormat } from '../api/types';
import { buildBracket } from './bracketGeometry';

/** Mock export: STL / GLB built in the browser. 3MF and STEP need the real forma worker. */
export async function exportMock(m: BracketDims, format: ExportFormat): Promise<Blob> {
  const group = buildBracket(m);
  group.updateMatrixWorld(true);
  if (format === 'stl') {
    const data = new STLExporter().parse(group, { binary: true }) as DataView;
    return new Blob([data.buffer as ArrayBuffer], { type: 'model/stl' });
  }
  if (format === 'glb') {
    // Standard glTF like the backend's: Y-up, metres.
    const wrap = new THREE.Group();
    wrap.rotation.x = -Math.PI / 2;
    wrap.scale.setScalar(0.001);
    wrap.add(group);
    wrap.updateMatrixWorld(true);
    const buf = (await new GLTFExporter().parseAsync(wrap, { binary: true })) as ArrayBuffer;
    return new Blob([buf], { type: 'model/gltf-binary' });
  }
  throw new ApiError(501, 'mock_unsupported', `演示模式不支持导出 ${format.toUpperCase()}，连接后端后可用`);
}
