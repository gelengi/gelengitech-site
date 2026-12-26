// 3B kitaplık salonu (three.js). React'ten bağımsızdır; bileşen yalnızca olayları dinler ve komut verir.
// Hareket yokken kare çizilmez, dolap dokuları yalnızca kameraya yakınken bellekte tutulur.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Book } from '../types';
import { CASE, buildLayout, caseCenter, neighbour, rowFloor, type Arrangement, type LibraryLayout, type Placement } from './layout';
import type { HallTheme } from './themes';
import {
  SERIF,
  SANS,
  drawAtlas,
  floorTexture,
  labelTexture,
  lightWashTexture,
  nicheShadowTexture,
  plainCoverCanvas,
  planAtlas,
  roundGlowTexture,
  spineColor,
  toTexture,
  woodTexture,
  type UvRect,
} from './textures';

const FOV = 38;
const TAN = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
const EYE = 1.07;
const HERO_MS = 950;
const IDLE_MS = 5000;
const BLOOM_ORDER = 10;

export interface HallEvents {
  onHover: (book: Book | null, x: number, y: number) => void;
  onPick: (book: Book | null) => void;
  onMove: (progress: number, sectionKey: string) => void;
  onCursor: (book: Book) => void;
  onTour: (active: boolean) => void;
  onLost: () => void;
}

interface BookNode {
  placement: Placement;
  mesh: THREE.Mesh;
  slide: number;
  slideTarget: number;
  delay: number;
  dim: boolean;
}

interface CaseNode {
  index: number;
  nodes: BookNode[];
  material: THREE.MeshStandardMaterial;
  dimMaterial: THREE.MeshStandardMaterial;
  plan: ReturnType<typeof planAtlas>;
  texture: THREE.Texture | null;
  entered: boolean;
}

interface Hero {
  node: BookNode;
  group: THREE.Group;
  hinge: THREE.Group;
  coverMaterial: THREE.MeshStandardMaterial;
  from: { position: THREE.Vector3; rotation: number; lean: number };
  t: number;
  direction: 1 | -1;
  open: number;
  openTarget: number;
}

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp = THREE.MathUtils.clamp;
const damp = THREE.MathUtils.damp;

/** Kutu; UV'ler: +z yüzü sırt atlasından, diğer yüzler atlasın düz renk/kağıt bölgesinden değil köşe renginden boyanır */
function bookGeometry(w: number, h: number, d: number, rect: UvRect, cover: THREE.Color): THREE.BufferGeometry {
  const geometry = new THREE.BoxGeometry(w, h, d);
  const uv = geometry.getAttribute('uv');
  const colors = new Float32Array(24 * 3);
  const paper = new THREE.Color('#e9dfca');
  // BoxGeometry yüz sırası: +x, -x, +y, -y, +z, -z (yüz başına 4 köşe)
  for (let i = 0; i < 24; i++) {
    const face = Math.floor(i / 4);
    if (face === 4) {
      uv.setXY(i, rect.u0 + uv.getX(i) * (rect.u1 - rect.u0), rect.v0 + uv.getY(i) * (rect.v1 - rect.v0));
      colors.set([1, 1, 1], i * 3);
    } else {
      uv.setXY(i, 0, 1); // atlasın sol üst köşesi beyaz bırakılır
      const color = face === 2 || face === 3 || face === 5 ? paper : cover;
      colors.set([color.r, color.g, color.b], i * 3);
    }
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

function cushion(w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
  return new RoundedBoxGeometry(w, h, d, 4, Math.min(w, h, d) * 0.42).translate(x, y, z);
}

function box(w: number, h: number, d: number, x: number, y: number, z: number, scale = 1.6): THREE.BufferGeometry {
  const geometry = new THREE.BoxGeometry(w, h, d);
  const uv = geometry.getAttribute('uv');
  const long = Math.max(w, h);
  for (let i = 0; i < uv.count; i++) {
    // damar yönü uzun kenarı izlesin
    const a = uv.getX(i);
    const b = uv.getY(i);
    if (w >= h) uv.setXY(i, a * long * scale + x, b * Math.max(h, d) * scale + y);
    else uv.setXY(i, b * long * scale + y, a * Math.max(w, d) * scale + x);
  }
  geometry.translate(x, y, z);
  return geometry;
}

export class LibraryHall {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 40);
  private readonly raycaster = new THREE.Raycaster();
  private readonly headlight = new THREE.PointLight('#ffffff', 1.4, 5, 1.6);
  private readonly loader = new THREE.TextureLoader();
  private room = new THREE.Group();
  private shelves = new THREE.Group();
  private cases: CaseNode[] = [];
  private byId = new Map<number, BookNode>();
  private layout: LibraryLayout = { placements: [], labels: [], sections: [], plaques: [], caseCount: 1 };
  private layoutKey = '';
  private animated = new Set<BookNode>();
  private covers = new Map<number, { mesh: THREE.Mesh; caseIndex: number; loaded: boolean }>();
  private lamps: { material: THREE.MeshBasicMaterial; wash: THREE.MeshBasicMaterial; level: number; delay: number }[] = [];
  private dust: THREE.Points | null = null;
  private veil: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;

  private view = { x: 0, y: EYE, d: 7 };
  private target = { x: 0, y: EYE, d: 3.2 };
  private fitDistance = 3.2;
  private velocity = 0;
  private pointer = new THREE.Vector2(0, 0);
  private hovered: BookNode | null = null;
  private cursor: BookNode | null = null;
  private hero: Hero | null = null;
  private pendingPick: number | null = null;
  private tour = 0;
  private matches: ReadonlySet<number> | null = null;

  private frame = 0;
  private last = 0;
  private activeUntil = 0;
  private started = 0;
  private lastSection = '';
  private lastProgress = -1;
  private disposed = false;
  private width = 1;
  private height = 1;
  private readonly small: boolean;
  private readonly cleanup: (() => void)[] = [];

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private theme: HallTheme,
    private arrangement: Arrangement,
    private readonly coverUrl: (book: Book, small: boolean) => string,
    private readonly events: HallEvents,
    private readonly reducedMotion: boolean,
  ) {
    this.small = Math.min(window.innerWidth, window.innerHeight) < 640;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.small ? 2 : 1.75));
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.loader.setCrossOrigin('anonymous');
    this.veil = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), new THREE.MeshBasicMaterial({ color: '#000000', transparent: true, opacity: 0, depthWrite: false, fog: false }));
    this.veil.renderOrder = BLOOM_ORDER * 2;
    this.veil.visible = false;
    this.camera.add(this.veil);
    this.scene.add(this.camera, this.headlight, this.room, this.shelves);
    this.bindInput();
    if (reducedMotion) this.view.d = this.target.d;
  }

  // ---------------------------------------------------------------- dış arayüz

  setBooks(books: readonly Book[]): void {
    const key = `${this.arrangement}|${books.map((b) => `${b.id}:${b.title}:${b.author}:${b.genre}:${b.pageCount}:${b.imageUrl}:${b.status}`).join('|')}`;
    if (key === this.layoutKey) {
      for (const book of books) {
        const node = this.byId.get(book.id);
        if (node) node.placement.book = book;
      }
      return;
    }
    const first = this.layoutKey === '';
    this.layoutKey = key;
    const heroId = this.hero && this.hero.direction === 1 ? this.hero.node.placement.book.id : null;
    this.dropHero();
    this.layout = buildLayout(books, this.arrangement);
    this.buildRoom();
    this.buildShelves(first);
    this.applyMatches();
    this.target.x = this.clampX(this.target.x);
    if (first) {
      this.view.x = this.target.x;
      this.started = performance.now();
    }
    if (heroId !== null && this.byId.has(heroId)) this.pick(heroId, true);
    this.wake();
  }

  getLayout(): LibraryLayout {
    return this.layout;
  }

  setTheme(theme: HallTheme): void {
    if (theme === this.theme) return;
    this.theme = theme;
    this.rebuild();
  }

  setArrangement(arrangement: Arrangement): void {
    if (arrangement === this.arrangement) return;
    this.arrangement = arrangement;
    this.target.x = 0;
    this.rebuild();
  }

  private rebuild(): void {
    const books = this.layout.placements.map((item) => item.book);
    this.layoutKey = 'yenile';
    this.setBooks(books);
  }

  /** null: filtre yok. Aksi halde eşleşmeyenler geri çekilip kararır, kamera ilk eşleşmeye gider */
  setMatches(ids: ReadonlySet<number> | null): void {
    this.matches = ids;
    this.applyMatches();
    if (ids && ids.size > 0) {
      const near = this.layout.placements.filter((item) => ids.has(item.book.id)).sort((a, b) => Math.abs(a.x - this.target.x) - Math.abs(b.x - this.target.x))[0];
      if (near && Math.abs(near.x - this.target.x) > CASE.pitch * 0.4) this.goTo(near.x);
    }
    this.wake();
  }

  goTo(x: number): void {
    this.stopTour();
    this.velocity = 0;
    this.target.x = this.clampX(x);
    this.target.y = EYE;
    this.target.d = this.fitDistance;
    if (this.reducedMotion) Object.assign(this.view, this.target);
    this.wake();
  }

  pan(cases: number): void {
    this.goTo(caseCenter(Math.round(this.target.x / CASE.pitch) + cases));
  }

  zoom(factor: number): void {
    this.stopTour();
    this.target.d = clamp(this.target.d * factor, 0.95, this.fitDistance * 1.25);
    this.target.y = this.clampY(this.target.y);
    this.wake();
  }

  setTour(active: boolean): void {
    if (!active) {
      this.stopTour();
      return;
    }
    this.release();
    this.tour = this.target.x > this.maxX() - 0.2 ? -1 : 1;
    this.target.y = EYE;
    this.target.d = this.fitDistance * 0.72;
    this.events.onTour(true);
    this.wake();
  }

  /** Kitabı raftan çeker; uzaktaysa önce kamera o rafa gider */
  pick(id: number, immediate = false): void {
    const node = this.byId.get(id);
    if (!node) return;
    this.stopTour();
    if (this.hero) {
      if (this.hero.node === node && this.hero.direction === 1) return;
      this.dropHero();
    }
    this.setCursor(node, false);
    const { x } = node.placement;
    this.velocity = 0;
    if (Math.abs(this.view.x - x) > 0.75 && !immediate && !this.reducedMotion) {
      this.target.x = this.clampX(x);
      this.pendingPick = id;
      this.wake();
      return;
    }
    this.startHero(node, immediate || this.reducedMotion);
  }

  release(): void {
    this.pendingPick = null;
    if (!this.hero || this.hero.direction === -1) return;
    this.hero.direction = -1;
    this.hero.openTarget = 0;
    this.events.onPick(null);
    if (this.reducedMotion) this.dropHero();
    this.wake();
  }

  toggleCover(): void {
    if (!this.hero || this.hero.direction === -1) return;
    this.hero.openTarget = this.hero.openTarget ? 0 : 1;
    if (this.reducedMotion) this.hero.open = this.hero.openTarget;
    this.wake();
  }

  moveCursor(direction: 'left' | 'right' | 'up' | 'down'): void {
    this.stopTour();
    const current = this.cursor?.placement ?? this.nearestTo(this.view.x);
    if (!current) return;
    const next = this.cursor ? neighbour(this.layout, current, direction) : current;
    const node = this.byId.get(next.book.id);
    if (!node) return;
    this.setCursor(node, true);
    this.events.onCursor(next.book);
    if (this.hero) this.pick(next.book.id);
  }

  pickCursor(): void {
    if (this.cursor) this.pick(this.cursor.placement.book.id);
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    for (const off of this.cleanup) off();
    this.dropHero(true);
    this.clear(this.room);
    this.clear(this.shelves);
    this.clearCases();
    this.veil.geometry.dispose();
    this.veil.material.dispose();
    this.renderer.dispose();
  }

  // ---------------------------------------------------------------- sınırlar

  private maxX(): number {
    return caseCenter(this.layout.caseCount - 1);
  }

  private clampX(x: number): number {
    return clamp(x, -0.35, this.maxX() + 0.35);
  }

  private clampY(y: number): number {
    const half = this.target.d * TAN;
    const low = Math.min(EYE, 0.1 + half * 0.8);
    const high = Math.max(EYE, CASE.top + 0.12 - half * 0.8);
    return clamp(y, low, high);
  }

  private nearestTo(x: number): Placement | undefined {
    return this.layout.placements.filter((item) => item.row === 1).sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0];
  }

  // ---------------------------------------------------------------- kurulum

  private clear(group: THREE.Group): void {
    group.traverse((object) => {
      if (object instanceof THREE.Mesh || object instanceof THREE.Points) {
        object.geometry.dispose();
        for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
          const map = (material as THREE.MeshBasicMaterial).map;
          if (map) map.dispose();
          material.dispose();
        }
      }
    });
    group.clear();
  }

  private clearCases(): void {
    for (const item of this.cases) {
      item.texture?.dispose();
      item.material.dispose();
      item.dimMaterial.dispose();
    }
    this.cases = [];
    this.byId.clear();
    this.covers.clear();
    this.animated.clear();
    this.hovered = null;
    this.cursor = null;
  }

  private buildRoom(): void {
    this.clear(this.room);
    this.lamps = [];
    const { theme } = this;
    const span = this.maxX() + 12;
    const centre = this.maxX() / 2;
    this.scene.background = new THREE.Color(theme.wallTop);
    this.scene.fog = new THREE.Fog(theme.wallTop, 6, 15);

    this.room.add(new THREE.HemisphereLight('#fff4e2', theme.floor, theme.ambient));
    const key = new THREE.DirectionalLight('#fff1dc', theme.key);
    key.position.set(-1.2, 3.2, 4);
    this.room.add(key);
    this.headlight.color.set(theme.lamp);

    // Zemin
    const floorMap = floorTexture(theme);
    floorMap.repeat.set(span / 2.4, 2.4);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(span, 6), new THREE.MeshStandardMaterial({ map: floorMap, roughness: 0.55, metalness: 0.05 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(centre, 0, 2.7);
    this.room.add(floor);

    // Yolluk halı
    const rug = new THREE.Mesh(new THREE.PlaneGeometry(this.maxX() + 2.6, 0.95), new THREE.MeshStandardMaterial({ color: theme.rug, roughness: 1 }));
    rug.rotation.x = -Math.PI / 2;
    rug.position.set(centre, 0.004, 0.95);
    const trim = new THREE.Mesh(new THREE.PlaneGeometry(this.maxX() + 2.5, 0.85), new THREE.MeshStandardMaterial({ color: theme.metal, roughness: 1 }));
    trim.rotation.x = -Math.PI / 2;
    trim.position.set(centre, 0.006, 0.95);
    const inner = new THREE.Mesh(new THREE.PlaneGeometry(this.maxX() + 2.47, 0.82), new THREE.MeshStandardMaterial({ color: theme.rug, roughness: 1 }));
    inner.rotation.x = -Math.PI / 2;
    inner.position.set(centre, 0.008, 0.95);
    this.room.add(rug, trim, inner);

    // Duvar ve süpürgelik
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(span, 4), new THREE.MeshStandardMaterial({ color: theme.wall, roughness: 0.95 }));
    wall.position.set(centre, 2, -CASE.depth / 2 - 0.02);
    const skirting = new THREE.Mesh(new THREE.BoxGeometry(span, 0.13, 0.03), new THREE.MeshStandardMaterial({ color: theme.woodDark, roughness: 0.6 }));
    skirting.position.set(centre, 0.065, -CASE.depth / 2);
    this.room.add(wall, skirting);

    // Salonun adı
    const sign = labelTexture('Kitaplığım', theme, { height: 180, font: `italic 500 120px ${SERIF}`, plate: false });
    const signHeight = 0.3;
    const signMesh = new THREE.Mesh(new THREE.PlaneGeometry(signHeight * sign.aspect, signHeight), new THREE.MeshBasicMaterial({ map: sign.texture, transparent: true }));
    signMesh.position.set(0, CASE.top + 0.35, -CASE.depth / 2);
    this.room.add(signMesh);

    this.buildFurniture();
    this.buildDust(centre, this.maxX() + 3);
  }

  private buildFurniture(): void {
    const { theme } = this;
    const wood = () => new THREE.MeshStandardMaterial({ color: theme.woodDark, roughness: 0.55 });
    const metal = () => new THREE.MeshStandardMaterial({ color: theme.metal, roughness: 0.35, metalness: 0.55 });

    // Merdiven: ikinci dolaba yaslı
    if (this.layout.caseCount > 1) {
      const parts: THREE.BufferGeometry[] = [box(0.035, 2.05, 0.05, -0.19, 1.02, 0), box(0.035, 2.05, 0.05, 0.19, 1.02, 0)];
      for (let i = 1; i < 7; i++) parts.push(box(0.36, 0.022, 0.05, 0, i * 0.285, 0));
      const merged = mergeGeometries(parts);
      if (merged) {
        const ladder = new THREE.Mesh(merged, wood());
        ladder.position.set(caseCenter(this.layout.caseCount - 1) + CASE.pitch / 2 + 0.32, 0, 0.36);
        ladder.rotation.x = -0.17;
        this.room.add(ladder);
      }
    }

    // Okuma köşesi: koltuk, lambader, sehpa
    const nook = new THREE.Group();
    const cloth = new THREE.MeshStandardMaterial({ color: theme.rug, roughness: 0.9 });
    const seat = mergeGeometries([
      cushion(0.6, 0.15, 0.6, 0, 0.29, 0),
      cushion(0.57, 0.15, 0.55, 0, 0.42, 0.03),
      cushion(0.7, 0.72, 0.17, 0, 0.68, -0.28),
      cushion(0.15, 0.4, 0.66, -0.36, 0.4, 0),
      cushion(0.15, 0.4, 0.66, 0.36, 0.4, 0),
    ]);
    if (seat) nook.add(new THREE.Mesh(seat, cloth));
    const legs = mergeGeometries([box(0.05, 0.2, 0.05, -0.34, 0.1, 0.24), box(0.05, 0.2, 0.05, 0.34, 0.1, 0.24), box(0.05, 0.2, 0.05, -0.34, 0.1, -0.24), box(0.05, 0.2, 0.05, 0.34, 0.1, -0.24)]);
    if (legs) nook.add(new THREE.Mesh(legs, wood()));
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 1.5, 10), metal());
    pole.position.set(-0.62, 0.75, -0.2);
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.14, 0.025, 24), metal());
    foot.position.set(-0.62, 0.012, -0.2);
    const shadeMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.19, 0.24, 24, 1, true), new THREE.MeshBasicMaterial({ color: theme.lamp, side: THREE.DoubleSide }));
    shadeMesh.position.set(-0.62, 1.5, -0.2);
    const halo = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 1.7), new THREE.MeshBasicMaterial({ map: roundGlowTexture(), color: theme.lamp, transparent: true, opacity: 0.28, blending: THREE.AdditiveBlending, depthWrite: false }));
    halo.position.set(-0.62, 1.42, -0.12);
    const table = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.025, 28), wood());
    table.position.set(0.68, 0.46, 0.05);
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.46, 10), metal());
    stem.position.set(0.68, 0.23, 0.05);
    nook.add(pole, foot, shadeMesh, halo, table, stem);
    theme.spines.slice(0, 3).forEach((color, i) => {
      const pile = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.035, 0.14), new THREE.MeshStandardMaterial({ color, roughness: 0.7 }));
      pile.position.set(0.68, 0.49 + i * 0.036, 0.05);
      pile.rotation.y = (i - 1) * 0.3;
      nook.add(pile);
    });
    nook.position.set(-CASE.pitch / 2 - 0.85, 0, 0.45);
    nook.rotation.y = 0.35;
    this.room.add(nook);
  }

  private buildDust(centre: number, span: number): void {
    const count = this.reducedMotion ? 0 : this.small ? 50 : 110;
    this.dust = null;
    if (count === 0) return;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) positions.set([centre + (Math.random() - 0.5) * span, 0.3 + Math.random() * 1.8, 0.35 + Math.random() * 1.1], i * 3);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.dust = new THREE.Points(
      geometry,
      new THREE.PointsMaterial({ map: roundGlowTexture(), color: this.theme.lamp, size: 0.013, transparent: true, opacity: 0.4, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    this.room.add(this.dust);
  }

  private buildShelves(first: boolean): void {
    this.clear(this.shelves);
    this.clearCases();
    const { theme, layout } = this;
    const woodMap = woodTexture(theme.wood, theme.woodDark);
    const darkMap = woodTexture(theme.woodDark, theme.back);
    const boards: THREE.BufferGeometry[] = [];
    const frames: THREE.BufferGeometry[] = [];
    const niches: THREE.BufferGeometry[] = [];
    const backs: THREE.BufferGeometry[] = [];
    const { depth, board, inner, pitch, top } = CASE;
    const post = pitch - inner;

    for (let i = 0; i < layout.caseCount; i++) {
      const cx = caseCenter(i);
      backs.push(box(inner, top, 0.01, cx, top / 2, -depth / 2));
      boards.push(box(inner, CASE.base - board, depth - 0.03, cx, (CASE.base - board) / 2, -0.015));
      for (let row = 0; row < CASE.rows; row++) {
        const y = rowFloor(row);
        boards.push(box(inner, board, depth, cx, y - board / 2, 0));
        const niche = new THREE.PlaneGeometry(inner, CASE.rowPitch - board);
        niche.translate(cx, y + (CASE.rowPitch - board) / 2, -depth / 2 + 0.008);
        niches.push(niche);
      }
      // Taç
      frames.push(box(pitch + 0.02, 0.05, depth + 0.03, cx, top + 0.025, 0.01), box(pitch + 0.05, 0.03, depth + 0.07, cx, top + 0.065, 0.02));
    }
    for (let i = 0; i <= layout.caseCount; i++) {
      const x = caseCenter(i) - pitch / 2;
      frames.push(box(post, top, depth + 0.02, x, top / 2, 0.005), box(post * 0.42, top - 0.24, 0.012, x, top / 2, depth / 2 + 0.02), box(post + 0.02, 0.14, depth + 0.045, x, 0.07, 0.01));
    }
    const add = (parts: THREE.BufferGeometry[], material: THREE.Material) => {
      const merged = mergeGeometries(parts);
      for (const part of parts) part.dispose();
      if (merged) this.shelves.add(new THREE.Mesh(merged, material));
    };
    add(backs, new THREE.MeshStandardMaterial({ color: theme.back, roughness: 0.9 }));
    add(niches, new THREE.MeshBasicMaterial({ map: nicheShadowTexture(), transparent: true, depthWrite: false }));
    add(boards, new THREE.MeshStandardMaterial({ map: woodMap, roughness: 0.55 }));
    add(frames, new THREE.MeshStandardMaterial({ map: darkMap, roughness: 0.5 }));

    // Lambalar ve dolap başlıkları
    const washMap = lightWashTexture(theme.lamp);
    for (let i = 0; i < layout.caseCount; i++) {
      const cx = caseCenter(i);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.012, 0.2), new THREE.MeshStandardMaterial({ color: theme.metal, metalness: 0.6, roughness: 0.3 }));
      arm.position.set(cx, top + 0.14, depth / 2 + 0.01);
      const tube = new THREE.Mesh(new THREE.CapsuleGeometry(0.018, 0.34, 4, 12), new THREE.MeshStandardMaterial({ color: theme.metal, metalness: 0.6, roughness: 0.3 }));
      tube.rotation.z = Math.PI / 2;
      tube.position.set(cx, top + 0.13, depth / 2 + 0.12);
      const bulb = new THREE.MeshBasicMaterial({ color: theme.lamp, transparent: true, opacity: 0 });
      const glow = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.008, 0.016), bulb);
      glow.position.set(cx, top + 0.111, depth / 2 + 0.122);
      const wash = new THREE.MeshBasicMaterial({ map: washMap, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
      const washMesh = new THREE.Mesh(new THREE.PlaneGeometry(pitch * 1.9, top * 0.95), wash);
      washMesh.position.set(cx, top * 0.6, depth / 2 + 0.03);
      washMesh.renderOrder = BLOOM_ORDER;
      this.shelves.add(arm, tube, glow, washMesh);
      this.lamps.push({ material: bulb, wash, level: first && !this.reducedMotion ? 0 : 1, delay: first ? 250 + i * 170 : 0 });

      const plaque = layout.plaques[i];
      if (plaque) {
        const { texture, aspect } = labelTexture(plaque, theme, { height: 96, font: `600 50px ${SERIF}`, plate: true });
        const h = 0.066;
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(h * aspect, h), new THREE.MeshStandardMaterial({ map: texture, transparent: true, roughness: 0.45 }));
        mesh.position.set(cx, top + 0.034, depth / 2 + 0.058);
        this.shelves.add(mesh);
      }
    }
    for (const label of layout.labels) {
      const { texture, aspect } = labelTexture(label.text, theme, { height: 64, font: `600 34px ${SANS}`, plate: true, maxWidth: 700 });
      const h = 0.025;
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(h * aspect, h), new THREE.MeshStandardMaterial({ map: texture, transparent: true, roughness: 0.5 }));
      mesh.position.set(label.x + (h * aspect) / 2, rowFloor(label.row) - board / 2, depth / 2 + 0.002);
      this.shelves.add(mesh);
    }

    // Kitaplar
    const scale = this.small ? 1150 : 1650;
    for (let i = 0; i < layout.caseCount; i++) {
      const placements = layout.placements.filter((item) => item.caseIndex === i);
      const plan = planAtlas(placements, scale, this.small ? 1024 : 2048);
      const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, color: '#ffffff' });
      const dimMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, color: '#3d3733' });
      const nodes = placements.map((placement, order): BookNode => {
        const { thickness, height, depth: d } = placement;
        const rect = plan.rects.get(placement.book.id) ?? { u0: 0, v0: 0, u1: 1, v1: 1 };
        const mesh = new THREE.Mesh(bookGeometry(thickness, height, d, rect, new THREE.Color(spineColor(placement, theme))), material);
        const node: BookNode = { placement, mesh, slide: 0, slideTarget: 0, delay: 0, dim: false };
        mesh.userData.node = node;
        if (placement.faceOut) mesh.rotation.set(0, -Math.PI / 2, 0);
        else mesh.rotation.z = placement.lean;
        if (first && !this.reducedMotion) {
          node.slide = 0.3;
          node.delay = 350 + i * 120 + (order % 40) * 14 + placement.row * 90;
          this.animated.add(node);
        }
        this.placeMesh(node);
        this.byId.set(placement.book.id, node);
        this.shelves.add(mesh);
        if (placement.faceOut) this.addDisplayCover(node);
        return node;
      });
      this.cases.push({ index: i, nodes, material, dimMaterial, plan, texture: null, entered: !first });
    }
  }

  /** Öne dönük kitabın kapağı; görsel dolap yaklaşınca indirilir */
  private addDisplayCover(node: BookNode): void {
    const { placement, mesh } = node;
    const cover = new THREE.Mesh(new THREE.PlaneGeometry(placement.depth, placement.height), new THREE.MeshStandardMaterial({ color: spineColor(placement, this.theme), roughness: 0.5 }));
    cover.position.x = placement.thickness / 2 + 0.0008;
    cover.rotation.y = Math.PI / 2;
    cover.userData.node = node;
    mesh.add(cover);
    this.covers.set(placement.book.id, { mesh: cover, caseIndex: placement.caseIndex, loaded: false });
  }

  private placeMesh(node: BookNode): void {
    const { placement, mesh, slide } = node;
    mesh.position.set(placement.x, placement.y, placement.z + slide);
  }

  /** Kamera yakınındaki dolapların dokusunu üretir, uzaktakileri bırakır. Karede en çok bir dolap çizilir */
  private streamCases(): boolean {
    const reach = this.view.d * TAN * this.camera.aspect + CASE.pitch * (this.small ? 0.9 : 1.4);
    let built = false;
    const order = [...this.cases].sort((a, b) => Math.abs(caseCenter(a.index) - this.view.x) - Math.abs(caseCenter(b.index) - this.view.x));
    for (const item of order) {
      const distance = Math.abs(caseCenter(item.index) - this.view.x) - CASE.pitch / 2;
      if (distance < reach) {
        if (!item.texture && !built) {
          const canvas = drawAtlas(item.plan, this.theme);
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, 2, 2);
          }
          item.texture = toTexture(canvas, Math.min(8, this.renderer.capabilities.getMaxAnisotropy()));
          item.material.map = item.texture;
          item.dimMaterial.map = item.texture;
          item.material.needsUpdate = item.dimMaterial.needsUpdate = true;
          built = true;
        }
        for (const cover of this.covers.values()) if (cover.caseIndex === item.index && !cover.loaded) this.loadDisplayCover(cover);
      } else if (item.texture && distance > reach + CASE.pitch * 1.5) {
        item.texture.dispose();
        item.texture = null;
        item.material.map = item.dimMaterial.map = null;
        item.material.needsUpdate = item.dimMaterial.needsUpdate = true;
      }
    }
    return built;
  }

  private loadDisplayCover(cover: { mesh: THREE.Mesh; loaded: boolean }): void {
    cover.loaded = true;
    const node = cover.mesh.userData.node as BookNode;
    const { placement } = node;
    const url = this.coverUrl(placement.book, true);
    if (!url) return;
    this.loadCover(url, placement.depth / placement.height, (texture) => {
      const material = cover.mesh.material as THREE.MeshStandardMaterial;
      if (this.disposed || !cover.mesh.parent) {
        texture?.dispose();
        return;
      }
      material.map = material.emissiveMap = texture ?? toTexture(plainCoverCanvas(placement, this.theme));
      material.emissive.set('#ffffff');
      material.emissiveIntensity = node.dim ? 0 : 0.22;
      material.color.set(node.dim ? '#4a433e' : '#ffffff');
      material.needsUpdate = true;
      this.wake();
    });
  }

  private loadCover(url: string, aspect: number, done: (texture: THREE.Texture | null) => void): void {
    this.loader.load(
      url,
      (texture) => {
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = 4;
        // object-fit: cover
        const image = texture.image as { width: number; height: number };
        const ratio = image.width / image.height;
        if (ratio > aspect) {
          texture.repeat.x = aspect / ratio;
          texture.offset.x = (1 - texture.repeat.x) / 2;
        } else {
          texture.repeat.y = ratio / aspect;
          texture.offset.y = (1 - texture.repeat.y) / 2;
        }
        done(texture);
      },
      undefined,
      () => done(null),
    );
  }

  private applyMatches(): void {
    for (const item of this.cases) {
      for (const node of item.nodes) {
        const dim = this.matches !== null && !this.matches.has(node.placement.book.id);
        node.dim = dim;
        node.mesh.material = dim ? item.dimMaterial : item.material;
        const cover = this.covers.get(node.placement.book.id);
        if (cover) {
          const material = cover.mesh.material as THREE.MeshStandardMaterial;
          material.color.set(material.map ? (dim ? '#4a433e' : '#ffffff') : spineColor(node.placement, this.theme));
          material.emissiveIntensity = dim ? 0 : 0.22;
        }
        this.slideTo(node, this.restSlide(node));
      }
    }
  }

  private restSlide(node: BookNode): number {
    if (node === this.cursor || node === this.hovered) return node.placement.faceOut ? 0.03 : 0.055;
    if (this.matches && !node.dim) return 0.028;
    if (node.dim) return node.placement.faceOut ? 0 : -0.012;
    return 0;
  }

  private slideTo(node: BookNode, value: number): void {
    node.slideTarget = value;
    if (this.reducedMotion) {
      node.slide = value;
      this.placeMesh(node);
    } else if (Math.abs(node.slide - value) > 0.0005) this.animated.add(node);
  }

  private setCursor(node: BookNode | null, follow: boolean): void {
    const previous = this.cursor;
    this.cursor = node;
    if (previous) this.slideTo(previous, this.restSlide(previous));
    if (node) {
      this.slideTo(node, this.restSlide(node));
      const half = this.target.d * TAN * this.camera.aspect;
      if (follow) {
        if (Math.abs(node.placement.x - this.target.x) > half * 0.62) this.target.x = this.clampX(node.placement.x);
        if (Math.abs(node.placement.y - this.target.y) > this.target.d * TAN * 0.6) this.target.y = this.clampY(node.placement.y);
        if (this.reducedMotion) Object.assign(this.view, this.target);
      }
    }
    this.wake();
  }

  // ---------------------------------------------------------------- raftan çekilen kitap

  private startHero(node: BookNode, immediate: boolean): void {
    const { placement, mesh } = node;
    const { thickness, height, depth } = placement;
    const color = spineColor(placement, this.theme);
    const caseNode = this.cases[placement.caseIndex];
    const group = new THREE.Group();
    const board = 0.0035;

    // Sırt + arka kapak + sayfa bloğu: raftaki kutunun aynısı, ön kapak ayrı ve menteşeli
    const body = new THREE.Mesh(mesh.geometry.clone(), caseNode?.material ?? new THREE.MeshStandardMaterial({ color }));
    body.scale.x = (thickness - board) / thickness;
    body.position.x = -board / 2;
    const page = new THREE.Mesh(new THREE.PlaneGeometry(depth * 0.96, height * 0.97), new THREE.MeshStandardMaterial({ map: toTexture(plainCoverCanvas(placement, this.theme, true), 4), roughness: 0.95 }));
    page.rotation.y = Math.PI / 2;
    page.position.x = thickness / 2 - board + 0.0006;
    const hinge = new THREE.Group();
    hinge.position.set(thickness / 2 - board / 2, 0, depth / 2);
    const front = new THREE.Mesh(new THREE.BoxGeometry(board, height, depth), new THREE.MeshStandardMaterial({ color, roughness: 0.6 }));
    front.position.z = -depth / 2;
    // Kapak kendi rengini korusun: loş ışıkta fotoğraf kararmasın diye bir kısmı ışıktan bağımsızdır
    const plain = toTexture(plainCoverCanvas(placement, this.theme), 4);
    const coverMaterial = new THREE.MeshStandardMaterial({ map: plain, emissiveMap: plain, emissive: '#ffffff', emissiveIntensity: 0.38, roughness: 0.42 });
    const coverFace = new THREE.Mesh(new THREE.PlaneGeometry(depth, height), coverMaterial);
    coverFace.rotation.y = Math.PI / 2;
    coverFace.position.set(board / 2 + 0.0005, 0, -depth / 2);
    const lining = new THREE.Mesh(new THREE.PlaneGeometry(depth * 0.97, height * 0.97), new THREE.MeshStandardMaterial({ color: '#efe5d2', roughness: 1 }));
    lining.rotation.y = -Math.PI / 2;
    lining.position.set(-board / 2 - 0.0004, 0, -depth / 2);
    hinge.add(front, coverFace, lining);
    group.add(body, page, hinge);
    this.scene.add(group);

    const hero: Hero = {
      node,
      group,
      hinge,
      coverMaterial,
      from: { position: mesh.position.clone(), rotation: placement.faceOut ? -Math.PI / 2 : 0, lean: placement.lean },
      t: immediate ? 1 : 0,
      direction: 1,
      open: 0,
      openTarget: 0,
    };
    this.hero = hero;
    mesh.visible = false;
    this.veil.visible = true;
    this.events.onHover(null, 0, 0);
    this.events.onPick(placement.book);

    const swap = (texture: THREE.Texture | null) => {
      if (!texture) return;
      if (this.hero !== hero) {
        texture.dispose();
        return;
      }
      coverMaterial.map?.dispose();
      coverMaterial.map = coverMaterial.emissiveMap = texture;
      coverMaterial.needsUpdate = true;
      this.wake();
    };
    const url = this.coverUrl(placement.book, false);
    if (url) this.loadCover(url, depth / height, swap);
    this.wake();
  }

  private dropHero(silent = false): void {
    const { hero } = this;
    if (!hero) return;
    this.hero = null;
    this.scene.remove(hero.group);
    hero.group.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      object.geometry.dispose();
      const material = object.material as THREE.MeshStandardMaterial;
      if (this.cases.some((item) => item.material === material)) return; // dolapla ortak
      material.map?.dispose();
      material.dispose();
    });
    hero.node.mesh.visible = true;
    hero.node.slide = Math.max(hero.node.slide, 0);
    this.slideTo(hero.node, this.restSlide(hero.node));
    this.veil.visible = false;
    if (!silent && hero.direction === 1) this.events.onPick(null);
  }

  private updateHero(delta: number): boolean {
    const { hero } = this;
    if (!hero) return false;
    const { placement } = hero.node;
    hero.t = clamp(hero.t + (hero.direction * delta * 1000) / HERO_MS, 0, 1);
    if (hero.t === 0 && hero.direction === -1) {
      this.dropHero(true);
      return true;
    }
    hero.open = this.reducedMotion ? hero.openTarget : damp(hero.open, hero.openTarget, 5, delta);

    // Hedef: ekranın sol yarısı (masaüstü) ya da üst bölümü (telefon)
    const wide = this.camera.aspect > 1;
    const share = wide ? 0.62 : 0.4;
    const distance = placement.height / (share * 2 * TAN);
    const halfWidth = distance * TAN * this.camera.aspect;
    const offsetX = (wide ? -halfWidth * 0.3 : 0) + hero.open * placement.depth * (wide ? 0.3 : 0.42);
    const offsetY = wide ? 0.004 : distance * TAN * 0.42;
    const goal = new THREE.Vector3(this.camera.position.x + offsetX, this.camera.position.y + offsetY, this.camera.position.z - distance);

    const pull = clamp(hero.t / 0.3, 0, 1); // önce raftan düz çıkar
    const fly = easeInOut(clamp((hero.t - 0.2) / 0.8, 0, 1));
    const out = hero.from.position.clone();
    out.z += (placement.faceOut ? 0.1 : placement.depth + 0.05) * easeInOut(pull);
    hero.group.position.lerpVectors(out, goal, fly);
    hero.group.position.y += Math.sin(fly * Math.PI) * 0.04;
    const tiltX = this.reducedMotion ? 0 : this.pointer.y * 0.1;
    const tiltY = this.reducedMotion ? 0 : this.pointer.x * 0.22;
    const rest = -Math.PI / 2 + 0.3 - hero.open * 0.28;
    hero.group.rotation.set(tiltX * fly, THREE.MathUtils.lerp(hero.from.rotation, rest + tiltY, fly), hero.from.lean * (1 - fly));
    hero.hinge.rotation.y = -hero.open * 2.5;

    this.veil.position.z = -(distance + 0.3);
    this.veil.material.opacity = 0.58 * fly;
    return hero.t < 1 || Math.abs(hero.open - hero.openTarget) > 0.002;
  }

  // ---------------------------------------------------------------- döngü

  private wake(): void {
    if (this.disposed) return;
    this.activeUntil = performance.now() + IDLE_MS;
    if (!this.frame) {
      this.last = performance.now();
      this.frame = requestAnimationFrame(this.tick);
    }
  }

  private readonly tick = (now: number): void => {
    this.frame = 0;
    if (this.disposed) return;
    const delta = Math.min(0.05, Math.max(0.001, (now - this.last) / 1000));
    this.last = now;
    let busy = this.streamCases();

    // Kamera
    if (this.tour !== 0) {
      this.target.x += this.tour * delta * 0.24;
      if (this.target.x > this.maxX() || this.target.x < 0) {
        this.tour = this.target.x > this.maxX() ? -1 : 1;
        this.target.x = clamp(this.target.x, 0, this.maxX());
      }
      busy = true;
    } else if (Math.abs(this.velocity) > 0.01) {
      this.target.x = this.clampX(this.target.x + this.velocity * delta);
      this.velocity = damp(this.velocity, 0, 3.6, delta);
      busy = true;
    }
    const before = this.view.x;
    const smooth = this.dragging ? 22 : this.pendingPick !== null ? 5 : 4.2;
    this.view.x = damp(this.view.x, this.target.x, smooth, delta);
    this.view.y = damp(this.view.y, this.target.y, smooth, delta);
    this.view.d = damp(this.view.d, this.target.d, this.now() - this.started < 2600 ? 1.9 : 4.6, delta);
    const speed = (this.view.x - before) / delta;
    if (Math.abs(this.view.x - this.target.x) > 0.0005 || Math.abs(this.view.y - this.target.y) > 0.0005 || Math.abs(this.view.d - this.target.d) > 0.001) busy = true;
    this.camera.position.set(this.view.x, this.view.y, CASE.depth / 2 + this.view.d);
    const yaw = this.reducedMotion || this.hero ? 0 : clamp(-speed * 0.035, -0.12, 0.12) - this.pointer.x * 0.018;
    this.camera.rotation.y = damp(this.camera.rotation.y, yaw, 5, delta);
    this.headlight.position.set(this.view.x + this.pointer.x * 0.5, this.view.y + 0.35, CASE.depth / 2 + Math.min(1.3, this.view.d));

    if (this.pendingPick !== null && Math.abs(this.view.x - this.target.x) < 0.12) {
      const node = this.byId.get(this.pendingPick);
      this.pendingPick = null;
      if (node) this.startHero(node, false);
    }

    // Kitapların kayması
    const elapsed = now - this.started;
    for (const node of this.animated) {
      if (elapsed < node.delay) {
        busy = true;
        continue;
      }
      node.slide = damp(node.slide, node.slideTarget, node.delay > 0 ? 6 : 13, delta);
      if (Math.abs(node.slide - node.slideTarget) < 0.0004) {
        node.slide = node.slideTarget;
        node.delay = 0;
        this.animated.delete(node);
      } else busy = true;
      this.placeMesh(node);
    }

    // Lambalar sırayla yanar
    for (const lamp of this.lamps) {
      if (elapsed > lamp.delay && lamp.level < 1) {
        lamp.level = Math.min(1, lamp.level + delta * 1.8);
        busy = true;
      } else if (lamp.level < 1) busy = true;
      lamp.material.opacity = lamp.level;
      lamp.wash.opacity = lamp.level * this.theme.lampStrength;
    }

    if (this.updateHero(delta)) busy = true;

    if (this.dust) {
      const positions = this.dust.geometry.getAttribute('position');
      for (let i = 0; i < positions.count; i++) {
        let y = positions.getY(i) + delta * 0.012;
        if (y > 2.2) y = 0.3;
        positions.setY(i, y);
        positions.setX(i, positions.getX(i) + Math.sin(now * 0.0003 + i) * delta * 0.012);
      }
      positions.needsUpdate = true;
    }

    this.renderer.render(this.scene, this.camera);
    this.report();
    if (busy) this.activeUntil = now + IDLE_MS;
    if (now < this.activeUntil && !document.hidden) this.frame = requestAnimationFrame(this.tick);
  };

  private now(): number {
    return performance.now();
  }

  private report(): void {
    const progress = this.maxX() > 0 ? clamp(this.view.x / this.maxX(), 0, 1) : 0;
    const { sections } = this.layout;
    let current = sections[0]?.key ?? '';
    let best = Infinity;
    // Ekranın ortasına en yakın kitabın bölümü
    for (const label of this.layout.labels) {
      if (label.row !== 1 && label.row !== 0) continue;
      const d = this.view.x - label.x;
      if (d >= -0.1 && d < best) {
        best = d;
        current = sections.find((section) => section.label === label.text)?.key ?? current;
      }
    }
    if (Math.abs(progress - this.lastProgress) > 0.002 || current !== this.lastSection) {
      this.lastProgress = progress;
      this.lastSection = current;
      this.events.onMove(progress, current);
    }
  }

  // ---------------------------------------------------------------- girdi

  private dragging = false;
  private pointers = new Map<number, { x: number; y: number }>();

  private bindInput(): void {
    const { canvas } = this;
    const on = <K extends keyof HTMLElementEventMap>(type: K, handler: (event: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions) => {
      canvas.addEventListener(type, handler, options);
      this.cleanup.push(() => canvas.removeEventListener(type, handler, options));
    };
    let start = { x: 0, y: 0, time: 0 };
    let moved = 0;
    let samples: { x: number; time: number }[] = [];
    let pinch = 0;

    on('pointerdown', (event) => {
      canvas.setPointerCapture(event.pointerId);
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      this.stopTour();
      this.velocity = 0;
      if (this.pointers.size === 1) {
        start = { x: event.clientX, y: event.clientY, time: performance.now() };
        moved = 0;
        samples = [{ x: event.clientX, time: start.time }];
      } else {
        moved = 99;
        pinch = this.pinchSize();
      }
      this.wake();
    });
    on('pointermove', (event) => {
      const rect = canvas.getBoundingClientRect();
      this.pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -(((event.clientY - rect.top) / rect.height) * 2 - 1));
      const previous = this.pointers.get(event.pointerId);
      if (!previous) {
        if (event.pointerType === 'mouse') this.hover(event.clientX - rect.left, event.clientY - rect.top);
        this.wake();
        return;
      }
      const dx = event.clientX - previous.x;
      const dy = event.clientY - previous.y;
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (this.pointers.size > 1) {
        const size = this.pinchSize();
        if (pinch > 0 && size > 0 && !this.hero) this.zoom(pinch / size);
        pinch = size;
        return;
      }
      moved = Math.max(moved, Math.hypot(event.clientX - start.x, event.clientY - start.y));
      if (moved < 6 || this.hero) return;
      this.dragging = true;
      this.setHover(null);
      const perPixel = (2 * this.view.d * TAN) / this.height;
      this.target.x = this.clampX(this.target.x - dx * perPixel);
      this.target.y = this.clampY(this.target.y + dy * perPixel);
      samples.push({ x: event.clientX, time: performance.now() });
      if (samples.length > 6) samples.shift();
      this.wake();
    });
    const end = (event: PointerEvent) => {
      if (!this.pointers.delete(event.pointerId)) return;
      const wasDragging = this.dragging;
      if (this.pointers.size > 0) return;
      this.dragging = false;
      if (event.type === 'pointercancel') return;
      if (wasDragging) {
        const first = samples[0];
        const lastSample = samples[samples.length - 1];
        const now = performance.now();
        if (first && lastSample && now - lastSample.time < 80 && lastSample.time > first.time) {
          const perPixel = (2 * this.view.d * TAN) / this.height;
          this.velocity = clamp(((first.x - lastSample.x) / (lastSample.time - first.time)) * 1000 * perPixel, -7, 7) * (this.reducedMotion ? 0 : 1);
        }
        this.wake();
        return;
      }
      if (moved < 6) {
        const rect = canvas.getBoundingClientRect();
        this.click(event.clientX - rect.left, event.clientY - rect.top);
      }
    };
    on('pointerup', end);
    on('pointercancel', end);
    on('pointerleave', () => {
      this.setHover(null);
    });
    on(
      'wheel',
      (event) => {
        event.preventDefault();
        if (this.hero) return;
        this.stopTour();
        const unit = event.deltaMode === 1 ? 24 : 1;
        if (event.ctrlKey || event.metaKey) {
          this.zoom(Math.exp(event.deltaY * unit * 0.006));
          return;
        }
        const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        this.velocity = 0;
        this.target.x = this.clampX(this.target.x + delta * unit * 0.0022);
        this.setHover(null);
        this.wake();
      },
      { passive: false },
    );
    const lost = (event: Event) => {
      event.preventDefault();
      this.events.onLost();
    };
    canvas.addEventListener('webglcontextlost', lost);
    this.cleanup.push(() => canvas.removeEventListener('webglcontextlost', lost));

    const observer = new ResizeObserver(([entry]) => {
      if (entry) this.resize(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(canvas.parentElement ?? canvas);
    const visible = () => {
      if (!document.hidden) this.wake();
    };
    document.addEventListener('visibilitychange', visible);
    this.cleanup.push(() => observer.disconnect(), () => document.removeEventListener('visibilitychange', visible));
  }

  private pinchSize(): number {
    const [a, b] = [...this.pointers.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }

  private resize(width: number, height: number): void {
    if (width < 2 || height < 2) return;
    const full = Math.abs(this.target.d - this.fitDistance) < 0.05;
    this.width = width;
    this.height = height;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    // Dolap yüksekliği ekrana sığsın; alttaki gezinti çubuğuna pay bırakılır
    // Dik ekranda alt ve üst düğmeler daha çok yer kapladığı için kamera biraz geriler
    const visible = CASE.top + (width < height ? 1.18 : 0.62);
    this.fitDistance = clamp((visible / 2 / TAN) * (height < 520 ? 0.86 : 1), 2.2, 4.6);
    if (full || this.started === 0) this.target.d = this.fitDistance;
    if (this.reducedMotion) this.view.d = this.target.d;
    this.wake();
  }

  private hit(x: number, y: number): BookNode | null {
    this.raycaster.setFromCamera(new THREE.Vector2((x / this.width) * 2 - 1, -(y / this.height) * 2 + 1), this.camera);
    const reach = this.view.d * TAN * this.camera.aspect + CASE.pitch;
    const meshes = this.cases.filter((item) => Math.abs(caseCenter(item.index) - this.view.x) < reach + CASE.pitch / 2).flatMap((item) => item.nodes.map((node) => node.mesh));
    const found = this.raycaster.intersectObjects(meshes, false)[0];
    return found ? (found.object.userData.node as BookNode) : null;
  }

  private hover(x: number, y: number): void {
    if (this.hero || this.pendingPick !== null) {
      this.canvas.style.cursor = this.hero ? 'pointer' : 'default';
      return;
    }
    this.setHover(this.hit(x, y));
  }

  private setHover(node: BookNode | null): void {
    if (node === this.hovered) return;
    const previous = this.hovered;
    this.hovered = node;
    if (previous) this.slideTo(previous, this.restSlide(previous));
    this.canvas.style.cursor = node ? 'pointer' : 'grab';
    if (node) {
      this.slideTo(node, this.restSlide(node));
      const { placement } = node;
      const top = new THREE.Vector3(placement.x, placement.y + placement.height / 2 + 0.012, placement.z + placement.depth / 2).project(this.camera);
      this.events.onHover(placement.book, ((top.x + 1) / 2) * this.width, ((1 - top.y) / 2) * this.height);
    } else this.events.onHover(null, 0, 0);
    this.wake();
  }

  private click(x: number, y: number): void {
    if (this.hero) {
      this.raycaster.setFromCamera(new THREE.Vector2((x / this.width) * 2 - 1, -(y / this.height) * 2 + 1), this.camera);
      if (this.raycaster.intersectObject(this.hero.group, true).length > 0) this.toggleCover();
      else this.release();
      return;
    }
    const node = this.hit(x, y);
    if (node) this.pick(node.placement.book.id);
  }

  private stopTour(): void {
    if (this.tour === 0) return;
    this.tour = 0;
    this.target.x = this.view.x;
    this.target.d = this.view.d;
    this.events.onTour(false);
  }
}
