import { useEffect, useRef, useState } from "react";
import * as THREE from "three";

/* Hero scene: a 3D sales chart. Bars rise one by one, a glowing growth line traces their tops,
   the jade "arc of motion" from the logo orbits the chart, and particles drift upward like leads
   flowing in. Pauses when off-screen or the tab is hidden, and renders a still frame for
   people who prefer reduced motion. */

const JADE = 0x00b484;
const JADE_LIGHT = 0x5fd3ad;
const INK = 0x0f1012;
const HEIGHTS = [1.1, 1.5, 1.3, 2.0, 1.8, 2.5, 2.3, 3.0, 2.9, 3.6, 3.4, 4.2];

export default function Hero3D({ className }: { className?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
    } catch {
      setFailed(true);
      return;
    }
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor(0x000000, 0);
    el.appendChild(renderer.domElement);
    renderer.domElement.style.display = "block";

    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(INK, 14, 30);
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
    camera.position.set(7.5, 5.2, 11);
    const target = new THREE.Vector3(0, 1.8, 0);

    scene.add(new THREE.AmbientLight(0xffffff, 0.55));
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(5, 9, 6);
    scene.add(key);
    const glow = new THREE.PointLight(JADE, 30, 18);
    glow.position.set(-3, 4, 3);
    scene.add(glow);

    const chart = new THREE.Group();
    chart.scale.setScalar(0.92);
    scene.add(chart);

    // Floor grid
    const grid = new THREE.GridHelper(16, 16, JADE, 0x3a3c40);
    const gridMat = grid.material as THREE.LineBasicMaterial;
    gridMat.transparent = true;
    gridMat.opacity = 0.18;
    chart.add(grid);

    // Bars
    const gap = 0.95;
    const x0 = -((HEIGHTS.length - 1) * gap) / 2;
    const barGeo = new THREE.BoxGeometry(0.62, 1, 0.62);
    barGeo.translate(0, 0.5, 0); // grow from the floor
    const bars = HEIGHTS.map((h, i) => {
      const t = i / (HEIGHTS.length - 1);
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(0x1d1f22).lerp(new THREE.Color(JADE), 0.35 + t * 0.65),
        emissive: new THREE.Color(JADE),
        emissiveIntensity: 0.08 + t * 0.22,
        metalness: 0.25,
        roughness: 0.35,
        transparent: true,
        opacity: 0.92,
      });
      const m = new THREE.Mesh(barGeo, mat);
      m.position.set(x0 + i * gap, 0, 0);
      m.scale.y = 0.001;
      chart.add(m);
      return { mesh: m, h };
    });

    // Growth line through the bar tops
    const pts = HEIGHTS.map((h, i) => new THREE.Vector3(x0 + i * gap, h + 0.35, 0));
    const curve = new THREE.CatmullRomCurve3(pts);
    const tubeGeo = new THREE.TubeGeometry(curve, 160, 0.045, 8, false);
    const tubeMat = new THREE.MeshBasicMaterial({ color: JADE_LIGHT });
    const tube = new THREE.Mesh(tubeGeo, tubeMat);
    tubeGeo.setDrawRange(0, 0);
    chart.add(tube);
    const dotGeo = new THREE.SphereGeometry(0.11, 16, 16);
    const dotMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const dots = pts.map((p) => {
      const d = new THREE.Mesh(dotGeo, dotMat);
      d.position.copy(p);
      d.scale.setScalar(0.001);
      chart.add(d);
      return d;
    });

    // Orbiting arc (the logo's arc of motion)
    const ringGeo = new THREE.TorusGeometry(7.2, 0.05, 8, 160, Math.PI * 1.25);
    const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: JADE, transparent: true, opacity: 0.75 }));
    ring.rotation.x = Math.PI / 2.15;
    ring.position.y = 1.4;
    chart.add(ring);
    const ring2 = new THREE.Mesh(
      new THREE.TorusGeometry(8.4, 0.025, 8, 160, Math.PI * 0.8),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25 }),
    );
    ring2.rotation.x = Math.PI / 2.05;
    ring2.position.y = 0.6;
    chart.add(ring2);

    // Particles drifting upward
    const N = 420;
    const pGeo = new THREE.BufferGeometry();
    const pos = new Float32Array(N * 3);
    const speed = new Float32Array(N);
    const homeX = new Float32Array(N);
    const homeZ = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      homeX[i] = (Math.random() - 0.5) * 18;
      homeZ[i] = (Math.random() - 0.5) * 10;
      pos[i * 3] = homeX[i];
      pos[i * 3 + 1] = Math.random() * 9;
      pos[i * 3 + 2] = homeZ[i];
      speed[i] = 0.004 + Math.random() * 0.012;
    }
    pGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const pMat = new THREE.PointsMaterial({ color: JADE_LIGHT, size: 0.06, transparent: true, opacity: 0.7, depthWrite: false });
    const particles = new THREE.Points(pGeo, pMat);
    scene.add(particles);

    // Sizing. `orbit` is the camera's resting spot; the opening fly-in animates toward it.
    const orbit = { radius: Math.hypot(7.5, 13.5), angle: Math.atan2(7.5, 13.5), height: 5.2 };
    const resize = () => {
      const w = el.clientWidth || 1;
      const h = el.clientHeight || 1;
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = "100%";
      renderer.domElement.style.height = "100%";
      camera.aspect = w / h;
      // Pull back on narrow screens so the whole chart stays in view.
      const ar = w / h;
      const dist = ar < 0.9 ? 18 : ar < 1.2 ? 15.5 : 13.5;
      orbit.radius = Math.hypot(7.5, dist);
      orbit.angle = Math.atan2(7.5, dist);
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    // Pointer parallax
    const pointer = { x: 0, y: 0 };
    const onMove = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      pointer.x = ((e.clientX - r.left) / r.width - 0.5) * 2;
      pointer.y = ((e.clientY - r.top) / r.height - 0.5) * 2;
    };
    window.addEventListener("pointermove", onMove, { passive: true });

    // Animation
    let visible = true;
    const io = new IntersectionObserver(([en]) => (visible = en.isIntersecting));
    io.observe(el);
    const clock = new THREE.Clock();
    let frame = 0;
    const ease = (t: number) => 1 - Math.pow(1 - Math.min(Math.max(t, 0), 1), 3);
    const totalIdx = tubeGeo.index ? tubeGeo.index.count : 0;

    // Opening sequence (seconds): camera swoops in from far above while spiralling round the chart,
    // scattered particles gather, the arcs spin in and settle, then the bars rise and the line draws.
    const INTRO = 2.8;
    const BARS_AT = 1.5;
    const easeInOut = (t: number) => {
      const x = Math.min(Math.max(t, 0), 1);
      return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
    };

    const draw = (time: number) => {
      const fly = easeInOut(time / INTRO); // 0 → 1 over the intro
      const away = 1 - fly;

      // Camera: start 2.4x further out, 9 units higher and 1.6 rad round, then land on the orbit.
      const r = orbit.radius * (1 + away * 1.4);
      const a = orbit.angle + away * 1.6 + pointer.x * 0.05 * fly;
      camera.position.set(Math.sin(a) * r, orbit.height + away * 9 - pointer.y * 0.6 * fly, Math.cos(a) * r);
      camera.lookAt(target);

      bars.forEach(({ mesh, h }, i) => {
        const grow = ease((time - BARS_AT - i * 0.1) / 0.8);
        const breathe = 1 + Math.sin(time * 1.4 + i * 0.6) * 0.025 * grow;
        mesh.scale.y = Math.max(0.001, h * grow * breathe);
        dots[i].scale.setScalar(Math.max(0.001, ease((time - BARS_AT - 0.6 - i * 0.1) / 0.4)));
      });
      tubeGeo.setDrawRange(0, Math.floor(totalIdx * ease((time - BARS_AT - 0.5) / 2)));

      // Arcs spin in fast and slow down, growing from nothing.
      const ringIn = ease(time / 2.2);
      ring.scale.setScalar(Math.max(0.001, ringIn));
      ring2.scale.setScalar(Math.max(0.001, ease((time - 0.3) / 2.2)));
      ring.rotation.z = time * 0.18 + (1 - ringIn) * 6;
      ring2.rotation.z = -time * 0.12 - (1 - ringIn) * 4;

      chart.rotation.y = -0.35 + Math.sin(time * 0.25) * 0.18 * fly + pointer.x * 0.12 * fly;
      grid.position.y = -away * 2;
      gridMat.opacity = 0.18 * fly;

      // Particles start scattered 3x wider and gather toward the chart.
      const spread = 1 + (1 - ease(time / 2.4)) * 2;
      const p = pGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < N; i++) {
        let y = p.getY(i) + speed[i];
        if (y > 9) y = 0;
        p.setXYZ(i, homeX[i] * spread, y, homeZ[i] * spread);
      }
      pMat.opacity = 0.7 * Math.min(1, time / 0.6);
      p.needsUpdate = true;
      glow.intensity = 26 + Math.sin(time * 2) * 6;
      renderer.render(scene, camera);
    };

    const loop = () => {
      frame = requestAnimationFrame(loop);
      if (!visible || document.hidden) {
        clock.getDelta();
        return;
      }
      draw(clock.getElapsedTime());
    };
    if (reduce) draw(10);
    else loop();

    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      io.disconnect();
      window.removeEventListener("pointermove", onMove);
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((x) => x.dispose());
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  if (failed) {
    return (
      <div className={className}>
        <div className="grid h-full place-items-center text-sm text-stone-500">3D preview needs WebGL</div>
      </div>
    );
  }
  return <div ref={host} className={className} aria-hidden="true" />;
}
