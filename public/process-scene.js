/** Educational airflow cutaways. Numerical results remain server-authoritative. */
import * as THREE from './vendor/three/three.module.min.js';
import { OrbitControls } from './vendor/three/OrbitControls.js';

const INSTANCE = Symbol.for('buildvision.process.scene');
const COLORS = {a:0xd97706, b:0x2563eb, mixed:0x6d4aff, metal:0x9baac0, frame:0x6c7d96, water:0x0891b2, warm:0xe8753b};
const vector = values => new THREE.Vector3(...values);
const UP = new THREE.Vector3(0,1,0);

function disposeTree(root) {
  const geometries = new Set(), materials = new Set();
  root.traverse(object => {
    if (object.geometry) geometries.add(object.geometry);
    for (const material of [].concat(object.material || [])) materials.add(material);
  });
  geometries.forEach(geometry => geometry.dispose());
  materials.forEach(material => material.dispose());
  root.clear();
}

function button(text, action) {
  const element = document.createElement('button');
  element.type = 'button'; element.textContent = text;
  element.addEventListener('click',action);
  return element;
}

export function mountProcessScene(host, initialData = {}) {
  if (!host) return null;
  if (host[INSTANCE]) { host[INSTANCE].update(initialData); return host[INSTANCE]; }
  // Hide the whole overlay, including its opaque background, until it can draw.
  host.style.visibility = 'hidden';
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({alpha:true,antialias:true,powerPreference:'low-power'});
  } catch {
    return null;
  }
  host.classList.add('process-scene');
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1,1.75));
  renderer.setClearColor(0xffffff,0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.25;
  const canvas = renderer.domElement;
  canvas.className = 'process-scene-canvas';
  canvas.setAttribute('aria-hidden','true');
  host.append(canvas);
  const scene = new THREE.Scene();
  const group = new THREE.Group(); scene.add(group);
  scene.add(new THREE.HemisphereLight(0xffffff,0xa1b0c8,3));
  const light = new THREE.DirectionalLight(0xffffff,3.3); light.position.set(-3,6,7); scene.add(light);
  const rim = new THREE.DirectionalLight(0xb8ccff,2.2); rim.position.set(3,1,-4); scene.add(rim);
  const camera = new THREE.OrthographicCamera(-5,5,2.6,-2.6,.1,80);
  const orbit = new OrbitControls(camera,canvas);
  orbit.enableDamping = false; orbit.enableZoom = false; orbit.enablePan = false;
  orbit.rotateSpeed = .48;
  orbit.minPolarAngle = Math.PI * .28; orbit.maxPolarAngle = Math.PI * .68;
  orbit.minAzimuthAngle = -.55; orbit.maxAzimuthAngle = .7;
  // A diagram is primarily a page-reading surface. Touch scrolling remains native.
  orbit.touches.ONE = THREE.TOUCH.PAN;
  orbit.touches.TWO = THREE.TOUCH.DOLLY_PAN;
  const controls = document.createElement('div'); controls.className = 'process-scene-controls';
  controls.setAttribute('role','group'); controls.setAttribute('aria-label','Airflow illustration controls');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let data = {}, signature = '', paused = reduced.matches || Boolean(initialData.reducedMotion);
  let disposed = false, lost = false, visible = true, frame = 0, lastTime = 0, elapsed = 0, lastDraw = 0;
  let flows = [], animated = [], rotor = null;
  const pause = button('Pause flow',() => {paused = !paused; refreshAnimation();});
  pause.setAttribute('aria-label','Pause airflow animation');
  const reset = button('Reset view',resetView);
  const turnLeft = button('Rotate left',() => rotate(-.16));
  const turnRight = button('Rotate right',() => rotate(.16));
  turnLeft.className = 'process-scene-rotate'; turnRight.className = 'process-scene-rotate';
  controls.append(pause,turnLeft,turnRight,reset); host.append(controls);
  const hint = document.createElement('span'); hint.className = 'process-scene-hint';
  hint.textContent = 'Drag to explore'; host.append(hint);

  function material(color, opacity=1, metalness=.2) {
    return new THREE.MeshStandardMaterial({color,roughness:.42,metalness,transparent:opacity<1,opacity,depthWrite:opacity>=1,side:THREE.DoubleSide});
  }
  function mesh(geometry, surface, position=[0,0,0], parent=group) {
    const object = new THREE.Mesh(geometry,surface); object.position.copy(vector(position)); parent.add(object); return object;
  }
  function box(size,position,color,opacity=1,parent=group) {
    return mesh(new THREE.BoxGeometry(...size),material(color,opacity),position,parent);
  }
  function outline(size,position,color=COLORS.frame,opacity=.45,parent=group) {
    const geometry = new THREE.BoxGeometry(...size), edges = new THREE.EdgesGeometry(geometry); geometry.dispose();
    const object = new THREE.LineSegments(edges,new THREE.LineBasicMaterial({color,transparent:true,opacity}));
    object.position.copy(vector(position)); parent.add(object); return object;
  }
  function pipe(points,color,radius=.035,opacity=1,parent=group) {
    const curve = new THREE.CatmullRomCurve3(points.map(vector));
    const object = mesh(new THREE.TubeGeometry(curve,48,radius,8,false),material(color,opacity),[0,0,0],parent);
    return {object,curve};
  }
  function duct(center,size,color) {
    box(size,center,color,.065);
    outline(size,center,color,.33);
    for (const end of [-1,1]) {
      const x = center[0]+size[0]/2*end;
      outline([.045,size[1]+.07,size[2]+.07],[x,center[1],center[2]],color,.5);
    }
  }
  function arrow(curve,t,color,radius=.11) {
    const object = mesh(new THREE.ConeGeometry(radius,.3,16),material(color));
    object.position.copy(curve.getPoint(t));
    object.quaternion.setFromUnitVectors(UP,curve.getTangent(t).normalize());
    return object;
  }
  function flow(points,color,endColor=color,amount=1,lanes=3) {
    const curve = new THREE.CatmullRomCurve3(points.map(vector));
    const inactive = amount <= 0;
    const faint = inactive ? .1 : .26;
    const colorStart = new THREE.Color(color), colorEnd = new THREE.Color(endColor);
    for (let i=0;i<lanes;i++) {
      const offset = (i-(lanes-1)/2)*.15;
      const linePoints = curve.getPoints(65).map(point => point.add(new THREE.Vector3(0,offset,.05)));
      group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(linePoints),new THREE.LineBasicMaterial({color,transparent:true,opacity:faint})));
    }
    if (inactive) return;
    arrow(curve,.88,endColor,.095);
    const count = Math.max(7,Math.round(36*amount));
    const particles = new THREE.InstancedMesh(new THREE.SphereGeometry(.047,8,6),material(color),count);
    particles.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i=0;i<count;i++) particles.setColorAt(i,colorStart);
    particles.frustumCulled = false;
    group.add(particles);
    flows.push({curve,particles,count,colorStart,colorEnd,lanes,speed:.52/Math.max(1,curve.getLength()/4),seed:flows.length*.193});
  }
  function damper(x,y,color) {
    const assembly = new THREE.Group(); assembly.position.set(x,y,0); group.add(assembly);
    for (let i=0;i<4;i++) {
      const blade = box([.08,.19,.95],[0,(i-1.5)*.23,0],color,.68,assembly); blade.rotation.y=-.4;
    }
    box([.055,1.05,.055],[0,0,.51],COLORS.frame,.9,assembly);
  }
  function chamber(size=[2.3,2.6,1.5]) {
    box(size,[0,0,0],0xc2ccd9,.055);
    outline(size,[0,0,0],COLORS.frame,.58);
    box([size[0],.065,size[2]],[0,-size[1]/2,0],0xaebacd,.55);
    // The back panel leaves the flow paths unobscured through the front cutaway.
    box([size[0],size[1],.035],[0,0,-size[2]/2],0xe5edf7,.15);
  }
  function buildMixing() {
    chamber([2.55,2.9,1.5]);
    const fraction = Math.max(0,Math.min(1,Number.isFinite(data.mixingFraction)?data.mixingFraction:.3));
    duct([-2.75,1,0],[2.9,.85,1.05],COLORS.a);
    duct([-2.75,-1,0],[2.9,.85,1.05],COLORS.b);
    duct([2.75,0,0],[2.9,1.2,1.3],COLORS.mixed);
    damper(-1.72,1,COLORS.a); damper(-1.72,-1,COLORS.b);
    flow([[-4.25,1,0],[-1.45,1,0],[-.55,.85,0],[.8,.12,0],[1.45,.09,0]],COLORS.a,COLORS.mixed,fraction*1.7,3);
    flow([[-4.25,-1,0],[-1.45,-1,0],[-.55,-.85,0],[.8,-.12,0],[1.45,-.09,0]],COLORS.b,COLORS.mixed,(1-fraction)*1.7,3);
    flow([[1.45,0,0],[2.7,0,0],[4.35,0,0]],COLORS.mixed,COLORS.mixed,1.4,5);
    // Visual vanes make the plenum read as a real combining chamber.
    for (const y of [-.32,.32]) {
      const vane = box([.7,.025,1.12],[.63,y,0],0xc6cfe0,.45); vane.rotation.z = y>0 ? -.3 : .3;
    }
  }
  function buildWheel() {
    for (const [y,color] of [[.92,COLORS.a],[-.92,COLORS.b]]) {
      duct([-2.65,y,0],[3.1,.83,1.08],color);
      duct([2.65,y,0],[3.1,.83,1.08],color);
    }
    // Face-on cutaway exposes the rotor and its two separated stream sectors.
    // Stream direction and connectivity are schematic, not a mechanical section.
    rotor = new THREE.Group(); group.add(rotor);
    const disk = mesh(new THREE.CylinderGeometry(1.7,1.7,.38,72),material(0xa6b6c7,.46),[0,0,0],rotor); disk.rotation.x=Math.PI/2;
    for(const [start,color] of [[0,COLORS.a],[Math.PI,COLORS.b]]) {
      mesh(new THREE.CircleGeometry(1.61,48,start,Math.PI),material(color,.12),[0,0,.205]);
    }
    for (const z of [-.22,.22]) {
      mesh(new THREE.TorusGeometry(1.7,.065,10,80),material(COLORS.frame),[0,0,z],rotor);
      for (let i=0;i<32;i++) {
        const angle=i*Math.PI/16;
        pipe([[.2*Math.cos(angle),.2*Math.sin(angle),z],[1.64*Math.cos(angle),1.64*Math.sin(angle),z]],0xe4eaf3,.014,.85,rotor);
      }
      for (const radius of [.4,.65,.9,1.15,1.4,1.59]) {
        mesh(new THREE.TorusGeometry(radius,.012,5,64),material(0x647b97,.65),[0,0,z],rotor);
      }
    }
    const hub=mesh(new THREE.CylinderGeometry(.21,.21,.6,24),material(0x64748b),[0,0,0],rotor); hub.rotation.x=Math.PI/2;
    mesh(new THREE.TorusGeometry(1.81,.035,8,80),material(0x94a3b8,.65));
    box([3.56,.065,.65],[0,0,.03],0x64748b,.75);
    box([.2,.5,.85],[0,-1.97,0],0xa0afc3,.85);
    box([1.35,.09,1.2],[0,-2.2,0],0xa0afc3,.85);
    flow([[-4.3,.92,.53],[-1.1,.92,.53],[.3,.92,.53],[4.3,.92,.53]],COLORS.a,COLORS.a,1.1);
    flow([[4.3,-.92,.53],[1.1,-.92,.53],[-.3,-.92,.53],[-4.3,-.92,.53]],COLORS.b,COLORS.b,1.1);
  }
  function coil(warm) {
    const finColor=warm ? 0xe9ab7e : 0x9dc9de;
    for (let i=0;i<13;i++) box([.035,1.95,1.45],[-.72+i*.12,0,0],finColor,.72);
    for (const x of [-.83,.83]) box([.065,2.1,1.55],[x,0,0],0x8b9aaf,.75);
    const points=[];
    for(let i=0;i<6;i++) {
      const y=.8-i*.32, left=i%2===0;
      points.push([left?-.69:.69,y,.79],[left?.69:-.69,y,.79]);
    }
    pipe(points,warm ? 0xd98748 : 0x6c9daa,.045);
    pipe([[-.73,.8,-.8],[-.73,1.37,-.8],[-1.25,1.37,-.8]],warm ? COLORS.warm : COLORS.b,.055);
    pipe([[.73,-.8,-.8],[.73,-1.2,-.8],[1.3,-1.2,-.8]],warm ? 0xc56b33 : 0x5fa5b9,.055);
  }
  function droplets(points,color,count=12) {
    const curve=new THREE.CatmullRomCurve3(points.map(vector));
    const drops=new THREE.InstancedMesh(new THREE.SphereGeometry(.045,8,6),material(color,.8),count);
    drops.instanceMatrix.setUsage(THREE.DynamicDrawUsage); drops.frustumCulled=false; group.add(drops);
    animated.push({curve,drops,count});
  }
  function buildSingle() {
    const kind=data.kind, cooling=kind==='cooling_coil'||(kind==='sensible'&&!data.heating);
    const warming=kind==='hot_gas_reheat'||(kind==='sensible'&&data.heating);
    const evaporating=kind==='evaporative', humidifying=kind==='humidification';
    const moistureAdding=data.moistureAdding===true && data.fresh!==false;
    const startColor=COLORS.a;
    const endColor=COLORS.mixed;
    duct([-2.65,0,0],[3.05,1.38,1.55],startColor);
    duct([2.65,0,0],[3.05,1.38,1.55],endColor);
    chamber([2.25,2.35,1.75]);
    if(cooling||warming) coil(warming);
    if(kind==='cooling_coil') {
      box([2.02,.09,1.8],[0,-1.27,0],0x97b1c8,.8);
      pipe([[.65,-1.3,.45],[.65,-1.74,.45],[1.1,-1.74,.45]],COLORS.frame,.055);
      // A cooling coil may operate dry. Only solved moisture removal is condensate.
      if(data.condensing===true && data.fresh!==false) {
        box([1.9,.025,1.68],[0,-1.21,0],COLORS.water,.43);
        droplets([[-.35,-.87,.87],[-.35,-1.2,.87]],COLORS.water,7);
        droplets([[.45,-.87,.87],[.45,-1.2,.87]],COLORS.water,5);
        droplets([[1.1,-1.74,.45],[1.1,-2.05,.45]],COLORS.water,3);
      }
    }
    if(humidifying) {
      box([.78,.6,.7],[0,-1.62,0],0xe1e7ee,.85);
      pipe([[0,-1.3,0],[0,-.78,0],[0,.73,0]],0xa1b1c5,.07);
      for (let i=0;i<5;i++) {
        const y=-.6+i*.3;
        pipe([[0,y,0],[.22,y,0]],0xa1b1c5,.035);
        if(moistureAdding) droplets([[.22,y,0],[.65,y+.1,.05],[1.05,y+.1,.05]],COLORS.water,5);
      }
      // The distribution manifold adds moisture into the moving air.
      outline([.79,.61,.71],[0,-1.62,0],COLORS.frame,.4);
    }
    if(evaporating) {
      for (let i=0;i<15;i++) {
        const panel=box([.052,1.95,1.48],[-.65+i*.095,0,0],i%2?0x63a8ae:0x3d8b98,.8);
        panel.rotation.y=i%2?.09:-.09;
      }
      pipe([[-.85,1.15,0],[.85,1.15,0]],COLORS.water,.07);
      box([1.95,.11,1.75],[0,-1.16,0],0x93b9c3,.8);
      box([1.8,.025,1.62],[0,-1.08,0],COLORS.water,.4);
      if(moistureAdding) for(const x of [-.55,0,.55]) droplets([[x,1.12,.8],[x,-1.04,.8]],COLORS.water,6);
    }
    flow([[-4.3,0,.96],[-1.3,0,.96],[0,0,.96],[1.3,0,.96],[4.3,0,.96]],startColor,endColor,1.2,4);
    if(kind==='hot_gas_reheat') {
      // A distinct copper refrigerant loop identifies recovered-heat reheat.
      pipe([[-1.1,1.44,-.75],[1.25,1.44,-.75],[1.25,.78,-.75],[.83,.78,-.75]],0xca7a39,.067);
    }
  }
  const scratch = new THREE.Object3D(), color = new THREE.Color();
  function animateGeometry() {
    for (const item of flows) {
      for(let i=0;i<item.count;i++) {
        const t=(i/item.count+elapsed*item.speed*.2+item.seed)%1;
        scratch.position.copy(item.curve.getPoint(t));
        scratch.position.y+=((i%item.lanes)-(item.lanes-1)/2)*.15;
        scratch.position.z+=((i%3)-1)*.15+.03;
        scratch.scale.set(1.5,1,1); scratch.rotation.set(0,0,0); scratch.updateMatrix();
        item.particles.setMatrixAt(i,scratch.matrix);
        color.copy(item.colorStart).lerp(item.colorEnd,THREE.MathUtils.smoothstep(t,.35,.72));
        item.particles.setColorAt(i,color);
      }
      item.particles.instanceMatrix.needsUpdate=true; item.particles.instanceColor.needsUpdate=true;
    }
    for(const item of animated) {
      for(let i=0;i<item.count;i++) {
        const t=(i/item.count+elapsed*.32)%1;
        scratch.position.copy(item.curve.getPoint(t)); scratch.scale.set(.8,1.35,.8); scratch.rotation.set(0,0,0); scratch.updateMatrix();
        item.drops.setMatrixAt(i,scratch.matrix);
      }
      item.drops.instanceMatrix.needsUpdate=true;
    }
    if(rotor) rotor.rotation.z=elapsed*.15;
  }
  function draw() { if(!disposed&&!lost) renderer.render(scene,camera); }
  function resetView() {
    camera.position.set(data.kind==='wheel'?1.6:2.2,1.05,12);
    orbit.target.set(0,-.06,0); orbit.update(); draw();
  }
  function rotate(amount) {
    const offset=camera.position.clone().sub(orbit.target);
    const spherical=new THREE.Spherical().setFromVector3(offset);
    spherical.theta=THREE.MathUtils.clamp(spherical.theta+amount,orbit.minAzimuthAngle,orbit.maxAzimuthAngle);
    camera.position.copy(orbit.target).add(new THREE.Vector3().setFromSpherical(spherical));
    orbit.update(); draw();
  }
  function resize() {
    if(disposed||lost) return;
    const width=host.clientWidth, height=host.clientHeight;
    if(width<1||height<1) return;
    renderer.setSize(width,height,false);
    const ratio=width/height, halfWidth=Math.max(5,2.65*ratio), halfHeight=halfWidth/ratio;
    camera.left=-halfWidth; camera.right=halfWidth; camera.top=halfHeight; camera.bottom=-halfHeight;
    camera.updateProjectionMatrix(); draw();
  }
  const shouldAnimate=()=>!disposed&&!lost&&!paused&&visible&&!document.hidden&&data.fresh!==false;
  function tick(now) {
    frame=0;
    if(!shouldAnimate()) {lastTime=0; return;}
    elapsed+=lastTime?Math.min((now-lastTime)/1000,.06):0;
    lastTime=now;
    if(now-lastDraw>=1000/30) {animateGeometry(); draw(); lastDraw=now;}
    frame=requestAnimationFrame(tick);
  }
  function refreshAnimation() {
    if(frame) cancelAnimationFrame(frame);
    frame=0; lastTime=0;
    pause.disabled=data.fresh===false;
    pause.textContent=pause.disabled?'Flow paused':paused?'Play flow':'Pause flow';
    pause.setAttribute('aria-label',paused?'Play airflow animation':'Pause airflow animation');
    pause.dataset.paused=String(paused);
    if(shouldAnimate()) frame=requestAnimationFrame(tick);
    else draw();
  }
  function update(next) {
    if(disposed||lost) return;
    const kindChanged=data.kind!==next.kind;
    if(Boolean(data.reducedMotion)!==Boolean(next.reducedMotion)) paused=reduced.matches||Boolean(next.reducedMotion);
    data={...next};
    const nextSignature=JSON.stringify([data.kind,Boolean(data.heating),data.mixingFraction,data.condensing===true&&data.fresh!==false,data.moistureAdding===true&&data.fresh!==false]);
    if(signature===nextSignature) {refreshAnimation(); return;}
    const firstBuild=!signature;
    signature=nextSignature; flows=[]; animated=[]; rotor=null; disposeTree(group);
    if(data.kind==='mixing') buildMixing();
    else if(data.kind==='wheel') buildWheel();
    else buildSingle();
    animateGeometry(); if(firstBuild||kindChanged)resetView(); resize(); refreshAnimation();
  }
  function contextLost(event) {
    event.preventDefault(); lost=true; if(frame)cancelAnimationFrame(frame); frame=0;
    instance.available=false;
    host.style.visibility='hidden';
    delete host.dataset.sceneReady; canvas.hidden=true; controls.hidden=true; hint.hidden=true;
  }
  function motionChanged() {paused=reduced.matches||Boolean(data.reducedMotion); refreshAnimation();}
  const observer=new ResizeObserver(resize); observer.observe(host);
  const intersection=new IntersectionObserver(entries=>{visible=entries.some(entry=>entry.isIntersecting); refreshAnimation();},{threshold:.01}); intersection.observe(host);
  orbit.addEventListener('change',draw);
  document.addEventListener('visibilitychange',refreshAnimation);
  reduced.addEventListener('change',motionChanged);
  canvas.addEventListener('webglcontextlost',contextLost);
  const instance={available:true,update,resize,
    dispose() {
      if(disposed)return;
      disposed=true; if(frame)cancelAnimationFrame(frame);
      observer.disconnect(); intersection.disconnect(); orbit.dispose();
      document.removeEventListener('visibilitychange',refreshAnimation);
      reduced.removeEventListener('change',motionChanged);
      canvas.removeEventListener('webglcontextlost',contextLost);
      disposeTree(group); renderer.dispose(); renderer.forceContextLoss();
      canvas.remove(); controls.remove(); hint.remove();
      host.style.visibility='hidden';
      delete host.dataset.sceneReady; delete host[INSTANCE];
    }
  };
  host[INSTANCE]=instance;
  try { update(initialData); host.dataset.sceneReady='true'; host.style.visibility=''; }
  catch { instance.dispose(); return null; }
  return instance;
}

window.PsychroProcessScene={
  mount:mountProcessScene,
  dispose(host) { host?.[INSTANCE]?.dispose(); }
};
document.dispatchEvent(new CustomEvent('psychro:process-scene-ready'));
