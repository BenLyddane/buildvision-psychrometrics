/** Decorative Three.js extrusion of the supplied BuildVision mark. */
import * as THREE from './vendor/three/three.module.min.js';
import { SVGLoader } from './vendor/three/SVGLoader.js';

const INSTANCE = Symbol.for('buildvision.logo.three');

/**
 * Mount inside a container with an SVG or img fallback. The fallback remains
 * intact if WebGL or the local mark cannot load. No third-party calls are made.
 */
export async function mountBrandLogo(container) {
  if (!container) return null;
  if (container[INSTANCE]) return container[INSTANCE];
  let renderer;
  let group;
  try {
    const response = await fetch('/buildvision-mark-color.svg');
    if (!response.ok) throw new Error('Brand mark unavailable');
    const source = await response.text();
    const svg = new SVGLoader().parse(source);
    group = new THREE.Group();
    const face = new THREE.MeshStandardMaterial({color:0x4a3aff,metalness:0.28,roughness:0.28});
    const edge = new THREE.MeshStandardMaterial({color:0x3528be,metalness:0.42,roughness:0.3});
    for (const path of svg.paths) {
      for (const shape of SVGLoader.createShapes(path)) {
        const geometry = new THREE.ExtrudeGeometry(shape, {
          depth:20,bevelEnabled:true,bevelThickness:2.1,bevelSize:1.5,
          bevelSegments:3,curveSegments:20,steps:1,
        });
        geometry.translate(-100,-100.115,-10);
        geometry.scale(.012,.012,.012);
        geometry.computeVertexNormals();
        group.add(new THREE.Mesh(geometry,[face,edge]));
      }
    }
    if (!group.children.length) throw new Error('Brand mark has no geometry');
    renderer = new THREE.WebGLRenderer({antialias:true,alpha:true,powerPreference:'low-power'});
  } catch {
    group?.traverse(object=>object.geometry?.dispose());
    return {available:false,dispose(){},resize(){}};
  }

  const originalPosition = container.style.position;
  if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
  const canvas = renderer.domElement;
  canvas.setAttribute('aria-hidden','true');
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none;';
  renderer.setClearColor(0x000000,0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,1.75));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.3;
  const scene = new THREE.Scene();
  // Preserve winding and surface normals when converting SVG's downward Y axis.
  group.scale.y = -1;
  scene.add(group);
  const ambient = new THREE.HemisphereLight(0xe6e1ff,0x28204e,2.2);
  const key = new THREE.DirectionalLight(0xffffff,3.4);
  key.position.set(-3,5,5);
  const rim = new THREE.DirectionalLight(0xaaa0ff,4.5);
  rim.position.set(4,1,-3);
  const fill = new THREE.DirectionalLight(0x81dfff,1.15);
  fill.position.set(1,-2,3);
  scene.add(ambient,key,rim,fill);
  const camera = new THREE.PerspectiveCamera(34,1,.1,30);
  camera.position.set(0,0,5.8);
  group.rotation.set(-.12,-.38,-.06);
  container.append(canvas);
  const fallbacks = [...container.querySelectorAll('img,svg')].map(element=>({element,opacity:element.style.opacity}));
  let disposed = false;
  let frame = 0;
  let visible = true;
  let lastTime = 0;
  let lastRender = 0;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const shouldAnimate = ()=>!disposed&&visible&&!document.hidden&&!reduced.matches;
  const draw = ()=>{if(!disposed)renderer.render(scene,camera);};

  function resize() {
    if(disposed)return;
    const width=Math.max(1,container.clientWidth);
    const height=Math.max(1,container.clientHeight);
    renderer.setSize(width,height,false);
    camera.aspect=width/height;
    camera.position.z=width<height ? 5.8*height/width : 5.8;
    camera.updateProjectionMatrix();
    draw();
  }
  function tick(time) {
    frame=0;
    if(!shouldAnimate()){lastTime=0;return;}
    const delta=lastTime?Math.min((time-lastTime)/1000,.1):0;
    lastTime=time;
    group.rotation.y+=delta*.34;
    if(time-lastRender>=1000/30){draw();lastRender=time;}
    frame=requestAnimationFrame(tick);
  }
  function refreshAnimation() {
    if(frame){cancelAnimationFrame(frame);frame=0;}
    lastTime=0;
    if(shouldAnimate())frame=requestAnimationFrame(tick);
    else draw();
  }
  function contextLost(event) {
    event.preventDefault();
    visible=false;
    refreshAnimation();
    canvas.style.display='none';
    fallbacks.forEach(({element,opacity})=>element.style.opacity=opacity);
  }
  const intersection = new IntersectionObserver(entries=>{
    visible=entries.some(entry=>entry.isIntersecting);
    refreshAnimation();
  },{threshold:.01});
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  intersection.observe(container);
  document.addEventListener('visibilitychange',refreshAnimation);
  reduced.addEventListener('change',refreshAnimation);
  canvas.addEventListener('webglcontextlost',contextLost);
  resize();
  fallbacks.forEach(({element})=>element.style.opacity='0');
  refreshAnimation();
  const instance={
    available:true,
    resize,
    dispose(){
      if(disposed)return;
      disposed=true;
      if(frame)cancelAnimationFrame(frame);
      observer.disconnect();intersection.disconnect();
      document.removeEventListener('visibilitychange',refreshAnimation);
      reduced.removeEventListener('change',refreshAnimation);
      canvas.removeEventListener('webglcontextlost',contextLost);
      const materials=new Set();
      group.traverse(object=>{
        object.geometry?.dispose();
        if(Array.isArray(object.material))object.material.forEach(material=>materials.add(material));
        else if(object.material)materials.add(object.material);
      });
      materials.forEach(material=>material.dispose());
      renderer.dispose();renderer.forceContextLoss();canvas.remove();
      fallbacks.forEach(({element,opacity})=>element.style.opacity=opacity);
      container.style.position=originalPosition;
      delete container[INSTANCE];
    },
  };
  container[INSTANCE]=instance;
  return instance;
}

export const initBrandLogo = mountBrandLogo;
