/**
 * Three.js 渲染适配层。领域内核不认识 Three.js，这里只做「派生数据 → 显示对象」的转换。
 *
 * M1 每个实例一个 Mesh（交织位移让各实例几何不同，无法直接共享 InstancedMesh）。
 * 当实例数达到性能门槛时，可对未施加位移的实例改用 InstancedMesh（04-roadmap.md M2）。
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { DerivedModel } from '../../kernel/build.ts';
import type { PaperBallDocument } from '../../domain/types.ts';
import type { CameraSpec } from '../../fabrication/types.ts';
import type { ViewMode } from '../store.ts';

export interface SceneOptions {
  readonly viewMode: ViewMode;
  readonly showCarrier: boolean;
  readonly selectedInstanceId: string | null;
  readonly highlightInstanceIds: readonly string[];
}

export class SceneRenderer {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly content = new THREE.Group();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private frame = 0;
  private disposed = false;
  private fitted = false;
  private onPick: ((instanceId: string | null) => void) | null = null;

  constructor(private readonly container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color('#12161c');
    this.camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 1, 5000);
    this.camera.position.set(220, 160, 220);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;

    const hemi = new THREE.HemisphereLight('#dfe9f5', '#2a2f38', 1.1);
    const key = new THREE.DirectionalLight('#ffffff', 1.6);
    key.position.set(180, 240, 200);
    const fill = new THREE.DirectionalLight('#8fb7ff', 0.5);
    fill.position.set(-180, -120, -160);
    this.scene.add(hemi, key, fill, this.content);

    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown);
    window.addEventListener('resize', this.handleResize);
    this.animate();
  }

  setPickHandler(handler: (instanceId: string | null) => void): void {
    this.onPick = handler;
  }

  private handleResize = (): void => {
    if (this.disposed) return;
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (w === 0 || h === 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  private handlePointerDown = (event: PointerEvent): void => {
    if (!this.onPick) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.content.children, true);
    const hit = hits.find((h) => typeof h.object.userData.instanceId === 'string');
    this.onPick(hit ? (hit.object.userData.instanceId as string) : null);
  };

  private animate = (): void => {
    if (this.disposed) return;
    this.frame = requestAnimationFrame(this.animate);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  focusCamera(spec: CameraSpec): void {
    this.camera.position.set(spec.position[0], spec.position[1], spec.position[2]);
    this.controls.target.set(spec.target[0], spec.target[1], spec.target[2]);
    this.controls.update();
  }

  resetCamera(radiusMm: number): void {
    const d = radiusMm * 3.2;
    this.camera.position.set(d * 0.6, d * 0.45, d * 0.66);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
  }

  update(model: DerivedModel, doc: PaperBallDocument, options: SceneOptions): void {
    this.clearContent();
    const palette = doc.palette;
    const highlight = new Set(options.highlightInstanceIds);

    if (options.showCarrier) this.content.add(carrierWireframe(model));

    // 「分量」视图按刚体着色：融合点上 20 个同层同色的三角形会分成 5 个颜色，
    // 也就是 5 个四面体。不融合时它逐字等于按实例着色。
    const colorOf = (instanceIndex: number): string => {
      if (options.viewMode !== 'component') {
        return palette[model.instances[instanceIndex].colorIndex % palette.length];
      }
      const comp = model.fusion.componentOfInstance.get(model.instances[instanceIndex].index) ?? 0;
      return COMPONENT_COLORS[comp % COMPONENT_COLORS.length];
    };

    if (options.viewMode === 'skeleton') {
      this.content.add(centerlineLines(model, colorOf, options.selectedInstanceId));
      this.content.add(anchorPoints(model));
    } else {
      const diagnostic = options.viewMode === 'diagnostic';
      model.meshes.forEach((mesh, i) => {
        const instance = model.instances[i];
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
        geometry.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3));
        geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
        const selected = instance.id === options.selectedInstanceId;
        const material = new THREE.MeshStandardMaterial({
          color: diagnostic ? '#8d949c' : colorOf(i),
          roughness: 0.72,
          metalness: 0.02,
          side: THREE.DoubleSide,
          emissive: new THREE.Color(selected ? '#4488ff' : highlight.has(instance.id) ? '#2a5a2a' : '#000000'),
          emissiveIntensity: selected ? 0.5 : highlight.has(instance.id) ? 0.4 : 0,
          transparent: diagnostic,
          opacity: diagnostic ? 0.55 : 1,
        });
        const object = new THREE.Mesh(geometry, material);
        object.userData.instanceId = instance.id;
        this.content.add(object);
      });
    }

    if (options.viewMode === 'diagnostic') {
      this.content.add(crossingMarkers(model));
      this.content.add(violationMarkers(model));
    }

    if (!this.fitted) {
      this.fitted = true;
      this.resetCamera(doc.carrier.circumradiusMm);
    }
  }

  private clearContent(): void {
    for (const child of [...this.content.children]) {
      this.content.remove(child);
      disposeObject(child);
    }
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    window.removeEventListener('resize', this.handleResize);
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.clearContent();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

function disposeObject(object: THREE.Object3D): void {
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(material)) material.forEach((m) => m.dispose());
    else material?.dispose();
  });
}

function carrierWireframe(model: DerivedModel): THREE.Object3D {
  const positions: number[] = [];
  for (const edge of model.carrier.mesh.edges) {
    const he = model.carrier.mesh.halfEdges[edge.halfEdgeA];
    const a = model.carrier.mesh.positions[he.origin];
    const b = model.carrier.mesh.positions[model.carrier.mesh.halfEdges[he.next].origin];
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2]);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return new THREE.LineSegments(
    geometry,
    new THREE.LineBasicMaterial({ color: '#4b5563', transparent: true, opacity: 0.65 }),
  );
}

/**
 * 分量配色：与 `doc.palette` 分开，因为分量数与调色板长度没有关系，
 * 借用调色板会让「5 个四面体」在 4 色调色板下出现两个同色的分量。
 */
const COMPONENT_COLORS = [
  '#e15759', '#4e79a7', '#59a14f', '#f28e2b', '#b07aa1',
  '#76b7b2', '#edc948', '#ff9da7', '#9c755f', '#bab0ac',
];

function centerlineLines(
  model: DerivedModel,
  colorOf: (instanceIndex: number) => string,
  selectedId: string | null,
): THREE.Object3D {
  const group = new THREE.Group();
  model.displacedPolylines.forEach((points, i) => {
    const instance = model.instances[i];
    const positions: number[] = [];
    const n = points.length;
    for (let k = 0; k < n; k++) {
      const a = points[k];
      const b = points[(k + 1) % n];
      positions.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    const line = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
      color: instance.id === selectedId ? '#ffffff' : colorOf(i),
    }));
    line.userData.instanceId = instance.id;
    group.add(line);
  });
  return group;
}

function anchorPoints(model: DerivedModel): THREE.Object3D {
  const positions: number[] = [];
  for (const anchor of model.anchors) positions.push(...anchor.origin);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return new THREE.Points(geometry, new THREE.PointsMaterial({ color: '#f4b942', size: 3.5, sizeAttenuation: false }));
}

function crossingMarkers(model: DerivedModel): THREE.Object3D {
  const group = new THREE.Group();
  const geometry = new THREE.SphereGeometry(1.6, 10, 8);
  const over = new THREE.MeshBasicMaterial({ color: '#3aa17e' });
  const under = new THREE.MeshBasicMaterial({ color: '#3c6ea5' });
  model.crossings.forEach((c, i) => {
    const mesh = new THREE.Mesh(geometry, model.parity.aOverB[i] ? over : under);
    mesh.position.set((c.pa[0] + c.pb[0]) / 2, (c.pa[1] + c.pb[1]) / 2, (c.pa[2] + c.pb[2]) / 2);
    mesh.userData.crossingKey = c.key;
    group.add(mesh);
  });
  return group;
}

function violationMarkers(model: DerivedModel): THREE.Object3D {
  const group = new THREE.Group();
  const geometry = new THREE.SphereGeometry(2.6, 10, 8);
  const material = new THREE.MeshBasicMaterial({ color: '#e05263' });
  for (const v of model.clearance.violations.slice(0, 200)) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(v.point[0], v.point[1], v.point[2]);
    group.add(mesh);
  }
  return group;
}
