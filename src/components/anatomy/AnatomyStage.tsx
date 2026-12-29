"use client";

import {
  Component,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import * as THREE from "three";
import { Canvas, useFrame, useLoader, useThree } from "@react-three/fiber";
import { Environment, Lightformer, OrbitControls } from "@react-three/drei";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import {
  Minus,
  Plus,
  RotateCcw,
  RotateCw,
  Pause,
  Play,
  Scan,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import type { OrganModelEntry } from "@/lib/anatomy/types";
import { partsFor, type AnatomyPart } from "@/lib/anatomy/parts";
import { stableModelScale } from "@/lib/anatomy/viewer";

type Props = {
  entry: OrganModelEntry;
  reviewScene?: THREE.Group;
  selected?: AnatomyPart;
  onSelect: (part?: AnatomyPart) => void;
  guided: boolean;
};

type Mode = "Context" | "Isolate" | "Reference";

function prepare(source: THREE.Group, entry: OrganModelEntry) {
  const scene = source.clone(true);
  const parts = partsFor(entry.organId);
  const meshes: {
    mesh: THREE.Mesh;
    material: THREE.MeshPhysicalMaterial;
    color: THREE.Color;
    part?: AnatomyPart;
  }[] = [];
  scene.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    const src = node.material as THREE.MeshStandardMaterial;
    const material = new THREE.MeshPhysicalMaterial({
      color: src.color,
      map: src.map,
      normalMap: src.normalMap,
      roughness: 0.58,
      clearcoat: 0.4,
      clearcoatRoughness: 0.48,
      sheen: 0.28,
      sheenColor: 0xffe3d2,
      envMapIntensity: 0.75,
    });
    node.material = material;
    meshes.push({
      mesh: node,
      material,
      color: material.color.clone(),
      part: parts.find((p) => p.nodes.includes(node.name)),
    });
  });
  // Never render a partial highlight after an uncoordinated asset update.
  for (const part of parts) {
    if (meshes.filter((m) => m.part === part).length !== part.nodes.length)
      throw new Error("Anatomy model mismatch");
  }
  const box = new THREE.Box3().setFromObject(scene);
  const scale = stableModelScale(box.getSize(new THREE.Vector3()));
  const center = box.getCenter(new THREE.Vector3());
  return { scene, meshes, scale, center, box };
}

type ModelProps = Props & {
  mode: Mode;
  spinning: boolean;
  controls: React.RefObject<OrbitControlsImpl | null>;
  revision: number;
  ready: () => void;
};

function ReferenceModel(props: ModelProps) {
  const gltf = useLoader(GLTFLoader, props.entry.fallbackGlb, (loader) =>
    loader.setMeshoptDecoder(MeshoptDecoder),
  );
  return <Model {...props} source={gltf.scene} />;
}

function Scene(props: ModelProps) {
  return props.reviewScene ? (
    <Model {...props} source={props.reviewScene} />
  ) : (
    <ReferenceModel {...props} />
  );
}

function Model({
  entry,
  selected,
  onSelect,
  guided,
  mode,
  spinning,
  controls,
  revision,
  ready,
  source,
}: ModelProps & { source: THREE.Group }) {
  const model = useMemo(() => prepare(source, entry), [source, entry]);
  const { scene, meshes, scale, center, box } = model;
  const { camera, size, invalidate } = useThree();
  const motion = useRef<THREE.Group>(null);
  useEffect(() => {
    ready();
    return () => {
      for (const m of meshes) m.material.dispose();
    };
  }, [meshes, ready]);
  useLayoutEffect(() => {
    for (const { material, color, part } of meshes) {
      const active = selected && mode !== "Reference";
      const highlight = active && part === selected;
      const ghost = Boolean(active && !highlight);
      // Some named shapes are descendants of another mesh (trigone
      // inside bladder base). Hiding the parent also hides its children.
      material.visible = !ghost || mode !== "Isolate";
      material.color.copy(color);
      if (highlight) material.color.set(guided ? "#ffb348" : "#32cbbb");
      if (ghost) material.color.set("#94b9c2");
      material.emissive.set(highlight ? (guided ? "#6e3506" : "#005148") : "#000000");
      material.opacity = ghost ? 0.13 : 1;
      // Thin atlas surfaces (e.g. the bladder trigone) may face away
      // from the default camera. Keep the selected surface visible on turns.
      material.side = highlight ? THREE.DoubleSide : THREE.FrontSide;
      material.depthWrite = !ghost;
      material.transparent = ghost;
      material.needsUpdate = true;
    }
    invalidate();
  }, [meshes, selected, mode, guided, invalidate]);

  useLayoutEffect(() => {
    const orbit = controls.current;
    if (!orbit) return;
    const bounds = box.clone();
    if (selected && mode === "Isolate") {
      bounds.makeEmpty();
      scene.updateMatrixWorld(true);
      for (const { mesh, part } of meshes)
        if (part === selected) {
          if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
          const matrix = new THREE.Matrix4()
            .copy(scene.matrixWorld)
            .invert()
            .multiply(mesh.matrixWorld);
          bounds.union(mesh.geometry.boundingBox!.clone().applyMatrix4(matrix));
        }
    }
    const extent = bounds.getSize(new THREE.Vector3()).multiplyScalar(scale);
    const target = bounds.getCenter(new THREE.Vector3()).sub(center).multiplyScalar(scale);
    const halfFov = THREE.MathUtils.degToRad(entry.camera.fov / 2);
    const aspect = size.width / Math.max(1, size.height);
    const distance =
      Math.max(extent.x / (aspect * 0.8), extent.y / 0.79, extent.z * 0.65) /
        (2 * Math.tan(halfFov)) +
      extent.z * 0.42;
    orbit.minDistance = distance * 0.42;
    orbit.maxDistance = distance * 2.4;
    orbit.target.copy(target);
    camera.position.copy(
      new THREE.Vector3(...entry.camera.position).normalize().multiplyScalar(distance).add(target),
    );
    orbit.update();
    invalidate();
  }, [
    camera,
    controls,
    size.width,
    size.height,
    entry,
    revision,
    selected,
    mode,
    box,
    center,
    meshes,
    scene,
    scale,
    invalidate,
  ]);

  useFrame(({ clock }) => {
    if (!motion.current) return;
    const t = clock.elapsedTime;
    const beat =
      entry.organId === "heart"
        ? Math.pow(Math.max(0, Math.sin(t * 5)), 4) * 0.035
        : entry.organId === "lung"
          ? Math.sin(t * 1.4) * 0.025
          : 0;
    motion.current.scale.setScalar(spinning ? 1 + beat : 1);
  });
  return (
    <group ref={motion}>
      <group scale={scale}>
        <group position={center.clone().negate()}>
          <primitive
            object={scene}
            onClick={(event: import("@react-three/fiber").ThreeEvent<MouseEvent>) => {
              if (event.delta > 4) return;
              const hit = meshes.find((m) => m.mesh === event.object && m.material.visible);
              if (hit?.part && mode !== "Isolate") {
                event.stopPropagation();
                onSelect(hit.part);
              }
            }}
          />
        </group>
      </group>
    </group>
  );
}

class Boundary extends Component<{ children: ReactNode; onFail: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onFail();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

const tool =
  "inline-flex size-9 items-center justify-center rounded-full text-white hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-white";

export default function AnatomyStage(props: Props) {
  const { entry, selected, onSelect, guided } = props;
  const [webgl] = useState(() => {
    try {
      const ctx = document.createElement("canvas").getContext("webgl2");
      ctx?.getExtension("WEBGL_lose_context")?.loseContext();
      return Boolean(ctx);
    } catch {
      return false;
    }
  });
  const controls = useRef<OrbitControlsImpl>(null);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [revision, setRevision] = useState(0);
  const [mode, setMode] = useState<Mode>("Context");
  const [spinning, setSpinning] = useState(
    () => !selected && !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    setMode("Context");
    if (selected) setSpinning(false);
  }, [selected]);
  const ready = useMemo(() => () => setLoaded(true), []);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    function changed() {
      if (query.matches) setSpinning(false);
    }
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, []);
  const parts = partsFor(entry.organId);
  const choose = (part?: AnatomyPart) => {
    setMode("Context");
    setSpinning(false);
    onSelect(part);
  };
  const adjust = (angle: number, zoom = 1) => {
    const orbit = controls.current;
    if (!orbit) return;
    setSpinning(false);
    const camera = orbit.object;
    camera.position
      .sub(orbit.target)
      .applyAxisAngle(camera.up, angle)
      .multiplyScalar(zoom)
      .add(orbit.target);
    orbit.update();
  };
  if (!webgl || failed)
    return (
      <div role="status" className="border-y border-brand-line py-4 text-sm">
        {failed ? "The model could not load." : "3D needs WebGL 2 on this device."} You can still
        read the anatomy guide.
        {failed && (
          <button
            type="button"
            className="ml-2 font-semibold underline"
            onClick={() => {
              if (!props.reviewScene) useLoader.clear(GLTFLoader, entry.fallbackGlb);
              setLoaded(false);
              setFailed(false);
            }}
          >
            Retry 3D
          </button>
        )}
      </div>
    );
  return (
    <div className="@container overflow-hidden rounded-2xl bg-[#102c2a] text-white">
      <div className="grid @[680px]:grid-cols-[1fr_12.5rem]">
        <div
          className="min-w-0"
          style={{
            background: "radial-gradient(ellipse at 48% 44%, #345c60, #173639 62%, #102c2a)",
          }}
        >
          <div className="flex min-h-12 flex-wrap items-center justify-between gap-1 px-4 pt-2">
            <span className="flex items-center gap-2 text-sm font-semibold" aria-live="polite">
              <i
                className="size-2.5 rounded-full"
                style={{
                  background:
                    !selected || mode === "Reference" ? "#d9e5e4" : guided ? "#ffbf60" : "#62e4d0",
                }}
              />
              {selected && mode !== "Reference" ? selected.label : "Whole organ"}
            </span>
            <button
              type="button"
              className="flex min-h-9 items-center gap-1.5 rounded-full px-2 text-xs hover:bg-white/10"
              onClick={() => setSpinning(!spinning)}
            >
              {spinning ? <Pause size={14} /> : <Play size={14} />} {spinning ? "Pause" : "Rotate"}
            </button>
          </div>
          <div
            className="relative h-[clamp(15rem,40cqw,23rem)] cursor-grab active:cursor-grabbing"
            onPointerDown={() => setSpinning(false)}
            role="img"
            aria-label={
              "3D reference model. " +
              (selected && mode !== "Reference" ? selected.label + " selected." : "Whole organ.")
            }
          >
            <Boundary onFail={() => setFailed(true)}>
              <Canvas
                camera={{
                  position: entry.camera.position,
                  fov: entry.camera.fov,
                  near: 0.01,
                  far: 50,
                }}
                dpr={[1, 1.5]}
                frameloop={spinning ? "always" : "demand"}
                gl={{ antialias: true, alpha: true }}
                onCreated={({ gl }) => {
                  gl.domElement.addEventListener(
                    "webglcontextlost",
                    (event) => {
                      event.preventDefault();
                      setFailed(true);
                    },
                    { once: true },
                  );
                }}
              >
                <ambientLight intensity={0.68} />
                <directionalLight position={[3, 4, 4]} intensity={1.6} />
                <directionalLight position={[-3, 1, -2]} intensity={2.2} color="#a2e8ff" />
                <OrbitControls
                  ref={controls}
                  autoRotate={spinning}
                  autoRotateSpeed={0.8}
                  enablePan={false}
                  enableDamping={false}
                  enableZoom={false}
                />
                <Suspense fallback={null}>
                  <Environment resolution={128}>
                    <Lightformer intensity={3} position={[0, 4, 3]} scale={[5, 2]} />
                    <Lightformer
                      intensity={2}
                      position={[-3, 0, 2]}
                      scale={[2, 4]}
                      color="#c0f3ff"
                    />
                  </Environment>
                  <Scene
                    {...props}
                    mode={mode}
                    spinning={spinning}
                    controls={controls}
                    revision={revision}
                    ready={ready}
                    onSelect={choose}
                  />
                </Suspense>
              </Canvas>
            </Boundary>
            {!loaded && (
              <span className="absolute inset-0 grid place-items-center text-sm" role="status">
                Loading anatomy…
              </span>
            )}
          </div>
          <div
            role="group"
            aria-label="3D camera controls"
            className="flex flex-wrap items-center justify-center gap-1 px-2 pb-3"
          >
            <button
              type="button"
              className={tool}
              aria-label="Turn left"
              onClick={() => adjust(-Math.PI / 6)}
            >
              <ChevronLeft size={19} />
            </button>
            <button
              type="button"
              className={tool}
              aria-label="Turn right"
              onClick={() => adjust(Math.PI / 6)}
            >
              <ChevronRight size={19} />
            </button>
            <button
              type="button"
              className={tool}
              aria-label="Reverse view"
              onClick={() => adjust(Math.PI)}
            >
              <RotateCw size={17} />
            </button>
            <button
              type="button"
              className={tool}
              aria-label="Zoom out"
              onClick={() => adjust(0, 1.2)}
            >
              <Minus size={18} />
            </button>
            <button
              type="button"
              className={tool}
              aria-label="Zoom in"
              onClick={() => adjust(0, 1 / 1.2)}
            >
              <Plus size={18} />
            </button>
            <button
              type="button"
              className={tool}
              aria-label="Reset view"
              onClick={() => {
                setSpinning(false);
                setRevision((n) => n + 1);
              }}
            >
              <RotateCcw size={17} />
            </button>
          </div>
        </div>
        <div className="border-t border-white/15 p-4 @[680px]:border-t-0 @[680px]:border-l">
          <h4 className="flex items-center gap-2 font-medium">
            <Scan size={17} /> {parts.length ? "Explore parts" : "Explore in 3D"}
          </h4>
          <p className="mt-1 text-xs leading-5 text-[#c1d6d3]">
            {parts.length
              ? "Choose a part or tap the model."
              : "Drag to turn the model. Individual parts are unavailable."}
          </p>
          {parts.length > 0 && (
            <div
              className="mt-3 flex flex-wrap gap-1.5 @[680px]:grid"
              role="group"
              aria-label="Anatomy parts"
            >
              {[undefined, ...parts].map((part) => (
                <button
                  key={part?.label ?? "whole"}
                  type="button"
                  aria-pressed={selected === part}
                  onClick={() => choose(part)}
                  className={
                    "rounded-md px-2.5 py-1.5 text-left text-[13px] font-medium " +
                    (selected === part
                      ? guided && part
                        ? "bg-[#ffcf85] text-[#392303]"
                        : "bg-[#a2f3e4] text-[#10312e]"
                      : "bg-white/5 hover:bg-white/15")
                  }
                >
                  {part?.label ?? "Whole organ"}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      {selected && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/15 px-4 py-3 text-xs">
          <span className="font-medium">
            {mode === "Reference"
              ? "Reference view · No highlight"
              : guided && loaded
                ? "Gold · Named in report"
                : "Your selection"}
            {mode !== "Reference" && " · " + selected.label}
          </span>
          <div
            className="flex rounded-lg bg-black/20 p-1"
            role="group"
            aria-label="Highlight style"
          >
            {(["Context", "Isolate", "Reference"] as const).map((value) => (
              <button
                type="button"
                key={value}
                aria-pressed={mode === value}
                className="rounded-md px-2.5 py-2 aria-pressed:bg-white aria-pressed:text-brand-pine"
                onClick={() => {
                  setSpinning(false);
                  setMode(value);
                }}
              >
                {value}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
