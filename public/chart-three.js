/**
 * BuildVision Psychrometrics. Interactive view of server-computed T / W / h.
 * This module only maps authoritative coordinates. It does no psychrometrics.
 * Three.js r180 is locally bundled under its MIT license.
 */
import * as THREE from './vendor/three/three.module.min.js';
import { OrbitControls } from './vendor/three/OrbitControls.js';

const COLORS = ['#4A3AFF', '#22D3EE', '#A78BFA', '#4ADE80', '#60A5FA', '#FACC15'];
const STYLE_ID = 'bv-three-chart-styles';

function installStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
  .bv-three {position:relative;min-height:460px;height:100%;overflow:hidden;background:radial-gradient(ellipse at 50% 50%,#171342,#06042e 76%);font-family:Inter,system-ui,sans-serif;color:#fff;isolation:isolate;border-radius:6px}
  .bv-three canvas.bv-three-canvas {display:block;width:100%;height:100%;min-height:460px;outline:none;touch-action:none}
  .bv-three canvas:focus-visible {outline:2px solid #a78bfa;outline-offset:-3px}
  .bv-three-top {position:absolute;z-index:3;top:18px;left:20px;right:20px;display:flex;justify-content:space-between;align-items:flex-start;gap:12px;pointer-events:none}
  .bv-three-title {font-size:11px;letter-spacing:.12em;text-transform:uppercase;font-weight:600;color:#c9c6ee}
  .bv-three-subtitle {display:block;margin-top:6px;font-size:11px;letter-spacing:0;text-transform:none;color:#9691be;font-weight:400}
  .bv-three-controls {display:flex;flex-wrap:wrap;justify-content:flex-end;gap:5px;pointer-events:auto}
  .bv-three button {font:500 11px/1.3 Inter,system-ui,sans-serif;min-height:30px;cursor:pointer;appearance:none;border-radius:5px;border:1px solid #46406f;background:#1b1647;color:#d5d1f4;padding:6px 9px;transition:background .15s,border-color .15s}
  .bv-three button:hover {background:#332867;border-color:#8c81c5}
  .bv-three button:focus-visible {outline:2px solid #a78bfa;outline-offset:3px}
  .bv-three button[aria-pressed=true] {background:#3f31de;border-color:#7769ff;color:#fff}
  .bv-three-bottom {position:absolute;bottom:17px;left:20px;right:20px;display:flex;justify-content:space-between;align-items:flex-end;gap:16px;pointer-events:none;z-index:3}
  .bv-three-help {font-size:10px;color:#a49eca;line-height:1.7;max-width:200px}
  .bv-three-states {display:flex;flex-wrap:wrap;justify-content:flex-end;gap:5px;pointer-events:auto;max-width:68%}
  .bv-three-states button {display:flex;align-items:center;gap:6px;background:#141034e8;max-width:160px}
  .bv-three-states button span:last-child {overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
  .bv-three-state-dot {width:7px;height:7px;border-radius:50%;flex:0 0 auto;box-shadow:0 0 8px currentColor}
  .bv-three-tooltip {position:absolute;z-index:5;pointer-events:none;background:#fff;color:#1e1a4d;border:1px solid #e2e8f0;border-radius:8px;box-shadow:0 12px 40px #03011855;padding:12px 14px;min-width:180px;max-width:260px;font-size:11px;line-height:1.5}
  .bv-three-tooltip[hidden] {display:none}
  .bv-three-tooltip strong {display:block;font-size:12px;margin-bottom:7px;overflow-wrap:anywhere}
  .bv-three-tooltip dl {display:grid;grid-template-columns:1fr auto;gap:3px 16px;margin:0}
  .bv-three-tooltip dt {color:#64748b}.bv-three-tooltip dd {margin:0;font-variant-numeric:tabular-nums;font-weight:600}
  .bv-three-fallback {padding:80px 32px;text-align:center;min-height:360px;display:flex;flex-direction:column;align-items:center;justify-content:center}
  .bv-three-fallback strong {font-size:20px;font-weight:500}.bv-three-fallback p {font-size:13px;color:#b3add6;max-width:360px;line-height:1.7}
  @media(max-width:600px){.bv-three{min-height:360px}.bv-three canvas.bv-three-canvas{min-height:360px}.bv-three-top{top:12px;left:12px;right:12px}.bv-three-subtitle{max-width:120px;line-height:1.5}.bv-three-bottom{bottom:12px;left:12px;right:12px}.bv-three-help{max-width:110px;font-size:9px}.bv-three-states{max-width:65%}.bv-three-states button{max-width:105px;font-size:10px}.bv-three-controls{max-width:160px}.bv-three-title{font-size:10px}}
  @media(prefers-reduced-motion:reduce){.bv-three button{transition:none}}
  `;
  document.head.append(style);
}

function el(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function makeButton(label, action, pressed) {
  const button = el('button', '', label);
  button.type = 'button';
  if (pressed !== undefined) button.setAttribute('aria-pressed', String(pressed));
  button.addEventListener('click', action);
  return button;
}

function labelSprite(text, color = '#b9b2dd', scale = 0.48, weight = 500) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  context.font = `${weight} 38px Inter, Arial, sans-serif`;
  const textWidth = context.measureText(text).width;
  canvas.width = Math.ceil(textWidth + 24);
  canvas.height = 64;
  context.font = `${weight} 38px Inter, Arial, sans-serif`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillStyle = color;
  context.fillText(text, canvas.width / 2, canvas.height / 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({map:texture, transparent:true, depthTest:false, depthWrite:false});
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(scale * canvas.width / canvas.height, scale, 1);
  sprite.renderOrder = 5;
  return sprite;
}

function line(points, color, opacity = 1, dashed = false) {
  const geometry = new THREE.BufferGeometry().setFromPoints(points);
  const material = dashed
    ? new THREE.LineDashedMaterial({color,transparent:true,opacity,dashSize:0.09,gapSize:0.07,depthWrite:false})
    : new THREE.LineBasicMaterial({color,transparent:opacity<1,opacity,depthWrite:false});
  const mesh = new THREE.Line(geometry, material);
  if (dashed) mesh.computeLineDistances();
  return mesh;
}

function cleanupGroup(group) {
  group.traverse(object => {
    object.geometry?.dispose();
    const materials = Array.isArray(object.material) ? object.material : object.material ? [object.material] : [];
    for (const material of materials) {
      material.map?.dispose();
      material.dispose();
    }
  });
  group.clear();
}

function format(value, digits = 1) {
  return Number(value).toLocaleString('en-US', {maximumFractionDigits:Math.min(digits,2)});
}

/** Mount one isolated 3D chart. All result coordinates must come from the server. */
export async function createThreeChart(container, initialResult) {
  installStyles();
  const root = el('div', 'bv-three');
  const top = el('div', 'bv-three-top');
  const title = el('div', 'bv-three-title', 'Air in three dimensions');
  const subtitle = el('span', 'bv-three-subtitle', 'Temperature · Moisture · Enthalpy');
  title.append(subtitle);
  const controlsBar = el('div', 'bv-three-controls');
  top.append(title, controlsBar);
  const bottom = el('div', 'bv-three-bottom');
  const help = el('div', 'bv-three-help', 'Drag to orbit · Scroll to zoom');
  help.append(el('br'), document.createTextNode('Select a state to inspect'));
  const stateButtons = el('div', 'bv-three-states');
  stateButtons.setAttribute('aria-label', 'Inspect air states');
  bottom.append(help, stateButtons);
  const tooltip = el('div', 'bv-three-tooltip');
  tooltip.hidden = true;
  tooltip.setAttribute('role','status');
  root.append(top, bottom, tooltip);
  container.replaceChildren(root);

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({antialias:true,alpha:true,powerPreference:'low-power'});
  } catch {
    const fallback = el('div','bv-three-fallback');
    fallback.append(el('strong','', 'Your 2D chart is ready.'), el('p','', 'This browser could not start WebGL for the 3D view. Switch to the 2D chart to inspect every state and download your results.'));
    root.replaceChildren(fallback);
    return {update(){},reset(){},resize(){},dispose(){root.remove();},available:false};
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x06042e, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.className = 'bv-three-canvas';
  renderer.domElement.tabIndex = 0;
  renderer.domElement.setAttribute('role','img');
  renderer.domElement.setAttribute('aria-label','Interactive 3D psychrometric chart. Drag to orbit. Use arrow keys to rotate, plus and minus to zoom, or select an air state below.');
  root.prepend(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 150);
  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.enableDamping = false;
  orbit.enablePan = true;
  orbit.minDistance = 10;
  orbit.maxDistance = 45;
  orbit.maxPolarAngle = Math.PI * 0.82;
  orbit.minPolarAngle = 0.2;
  orbit.rotateSpeed = 0.7;
  orbit.zoomSpeed = 0.75;
  orbit.screenSpacePanning = true;
  const plot = new THREE.Group();
  const gridGroup = new THREE.Group();
  const surfaceGroup = new THREE.Group();
  const statesGroup = new THREE.Group();
  scene.add(plot,gridGroup,surfaceGroup,statesGroup);
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let result = initialResult;
  let stateMeshes = [];
  let selected = -1;
  let disposed = false;
  let isDragging = false;
  let pointerStart = null;
  let width = 800;
  let height = 480;
  let framingScale = 1;

  const render = () => {if (!disposed) renderer.render(scene,camera);};
  const reset = () => {
    orbit.target.set(0,2.2,-0.3);
    camera.position.copy(orbit.target).add(new THREE.Vector3(12.8,7,15.9).multiplyScalar(framingScale));
    orbit.update();
    render();
  };
  controlsBar.append(makeButton('Reset View',reset));
  const gridButton = makeButton('Grid', () => {
    gridGroup.visible = !gridGroup.visible;
    gridButton.setAttribute('aria-pressed',String(gridGroup.visible));
    render();
  },true);
  const surfaceButton = makeButton('Surface', () => {
    surfaceGroup.visible = !surfaceGroup.visible;
    surfaceButton.setAttribute('aria-pressed',String(surfaceGroup.visible));
    render();
  },true);
  controlsBar.append(gridButton,surfaceButton);

  function resize() {
    if (disposed) return;
    width = Math.max(root.clientWidth || container.clientWidth || 800, 280);
    height = width <= 600 ? 360 : 460;
    const nextFramingScale = Math.max(1, Math.min(1.55, 1.35 / (width / height)));
    // Retain both horizontal axes on narrow screens without changing the orbit.
    const framedOffset = camera.position.clone().sub(orbit.target).multiplyScalar(nextFramingScale / framingScale);
    camera.position.copy(orbit.target).add(framedOffset);
    framingScale = nextFramingScale;
    renderer.setSize(width,height,false);
    root.style.height = `${height}px`;
    camera.aspect = width/height;
    camera.updateProjectionMatrix();
    render();
  }

  function showState(index, x, y, announce = false) {
    const state = (result.chart_states || result.states)?.[index];
    if (!state) return;
    selected = index;
    for (const mesh of stateMeshes) {
      mesh.scale.setScalar(mesh.userData.index===index ? 1.45 : 1);
    }
    stateButtons.querySelectorAll('button').forEach((button,i) => button.setAttribute('aria-pressed',String(i===index)));
    tooltip.replaceChildren(el('strong','',`${index+1}. ${state.label}`));
    const definition = el('dl');
    const rows = [
      ['Dry bulb',`${format(state.dry_bulb)} ${result.units?.temperature || '°C'}`],
      ['Relative humidity',`${format(state.relative_humidity)}%`],
      ['Humidity ratio',`${format(state.humidity_ratio*(result.units?.system==='IP'?7000:1000),2)} ${result.units?.system==='IP'?'grains/lb':'g/kg'} dry air`],
      ['Enthalpy',`${format(state.enthalpy)} ${result.units?.enthalpy || 'kJ/kg dry air'}`],
    ];
    rows.forEach(([label,value]) => definition.append(el('dt','',label),el('dd','',value)));
    tooltip.append(definition);
    tooltip.hidden = false;
    tooltip.style.left = `${Math.max(12,Math.min(x??width-225,width-235))}px`;
    tooltip.style.top = `${Math.max(70,Math.min(y??80,height-195))}px`;
    if (announce) root.dispatchEvent(new CustomEvent('chart-display-state-select',{bubbles:true,detail:{index}}));
    render();
  }

  function hideTooltip() {
    tooltip.hidden = true;
    selected = -1;
    stateMeshes.forEach(mesh => mesh.scale.setScalar(1));
    stateButtons.querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed','false'));
    render();
  }

  function buildData(nextResult) {
    result = nextResult;
    selected = -1;
    tooltip.hidden = true;
    [plot,gridGroup,surfaceGroup,statesGroup].forEach(cleanupGroup);
    stateMeshes = [];
    stateButtons.replaceChildren();
    const curves = (result.chart_display_grid_si || result.chart_grid_si)?.curves || [];
    const points = (result.chart_display_points_si || result.chart_points_si || []).filter(p => [p.dry_bulb,p.humidity_ratio,p.enthalpy].every(Number.isFinite));
    const all = [...points,...curves.flatMap(curve=>curve.points)];
    if (!points.length) {
      subtitle.textContent = '3D coordinates are unavailable for this result';
      render();
      return;
    }
    const [tMin,tMax] = (result.chart_display_grid_si || result.chart_grid_si)?.bounds?.dry_bulb || [Math.min(...all.map(p=>p.dry_bulb))-5,Math.max(...all.map(p=>p.dry_bulb))+5];
    const wMax = (result.chart_display_grid_si || result.chart_grid_si)?.bounds?.humidity_ratio?.[1] || Math.max(...all.map(p=>p.humidity_ratio))*1.15;
    const hMin = Math.floor(Math.min(0,...all.map(p=>p.enthalpy))/20)*20;
    const hMax = Math.ceil(Math.max(...all.map(p=>p.enthalpy))/20)*20 || 20;
    const map = p => new THREE.Vector3(-5+(p.dry_bulb-tMin)/(tMax-tMin)*10,p.humidity_ratio/wMax*6,3-(p.enthalpy-hMin)/(hMax-hMin)*7);
    const origin = new THREE.Vector3(-5,0,3);
    const isIP = result.units?.system === 'IP';
    subtitle.textContent = `${format(result.pressure,2)} ${result.units?.pressure||'kPa'} · ${isIP?'IP':'SI'}`;

    // The box and tick values provide a real scale in every dimension.
    const axisColor = 0x8880b8;
    plot.add(line([origin,new THREE.Vector3(5.5,0,3)],axisColor,.8));
    plot.add(line([origin,new THREE.Vector3(-5,6.5,3)],axisColor,.8));
    plot.add(line([origin,new THREE.Vector3(-5,0,-4.5)],axisColor,.8));
    const tx=labelSprite(`Dry Bulb (${isIP?'°F':'°C'})`,'#c8c1f1',.42);
    tx.position.set(1,-.9,3.5);plot.add(tx);
    const wy=labelSprite(`Humidity (${isIP?'grains/lb':'g/kg'} dry air)`,'#c8c1f1',.4);
    wy.position.set(-5.5,7,3);plot.add(wy);
    const hz=labelSprite(`Enthalpy (${isIP?'Btu/lb':'kJ/kg'})`,'#c8c1f1',.4);
    hz.position.set(-7,-.7,-.2);plot.add(hz);
    for(let i=0;i<=5;i++) {
      const t=tMin+(tMax-tMin)*i/5;
      const x=-5+i*2;
      gridGroup.add(line([new THREE.Vector3(x,0,3),new THREE.Vector3(x,0,-4)],0x77709d,.2));
      const tick=labelSprite(format(isIP?t*1.8+32:t,0),'#938bab',.3);
      tick.position.set(x,-.35,3.25);plot.add(tick);
      const w=wMax*i/5;
      const y=i*1.2;
      gridGroup.add(line([new THREE.Vector3(-5,y,3),new THREE.Vector3(-5,y,-4)],0x77709d,.18));
      const wt=labelSprite(format(w*(isIP?7000:1000),wMax<.01?1:0),'#938bab',.3);
      wt.position.set(-5.5,y,3);plot.add(wt);
      const h=hMin+(hMax-hMin)*i/5;
      const z=3-i*1.4;
      gridGroup.add(line([new THREE.Vector3(-5,0,z),new THREE.Vector3(5,0,z)],0x77709d,.2));
      const ht=labelSprite(format(isIP?h/2.326:h,0),'#938bab',.3);
      ht.position.set(-5.5,-.25,z);plot.add(ht);
    }

    // Relative humidity curves are sampled by the deterministic Python engine.
    const ordered = curves.filter(c=>c.points?.length>1).sort((a,b)=>a.value-b.value);
    ordered.forEach((curve,index)=>{
      const color=new THREE.Color().setHSL(.66-index/Math.max(ordered.length-1,1)*.16,.66,.65);
      const curveLine=line(curve.points.map(map),color,curve.value===100?.95:.48);
      gridGroup.add(curveLine);
      const end=map(curve.points[curve.points.length-1]);
      if (curve.value%20===0 || curve.value===100) {
        const rh=labelSprite(`${curve.value}% RH`,curve.value===100?'#95eafa':'#a299d6',.29);
        rh.position.copy(end).add(new THREE.Vector3(.15,.2,-.05));
        gridGroup.add(rh);
      }
    });

    // Triangles join matching temperature samples only. No fitted properties.
    const vertices=[],colors=[];
    for(let c=0;c<ordered.length-1;c++) {
      const a=ordered[c].points,b=ordered[c+1].points;
      for(let i=0;i<Math.min(a.length,b.length)-1;i++) {
        if(Math.abs(a[i].dry_bulb-b[i].dry_bulb)>1e-6 || Math.abs(a[i+1].dry_bulb-b[i+1].dry_bulb)>1e-6) continue;
        for(const point of [a[i],b[i],a[i+1],a[i+1],b[i],b[i+1]]) {
          const v=map(point);vertices.push(v.x,v.y,v.z);
          const color=new THREE.Color().setHSL(.70-point.humidity_ratio/wMax*.18,.72,.53);
          colors.push(color.r,color.g,color.b);
        }
      }
    }
    if(vertices.length) {
      const geometry=new THREE.BufferGeometry();
      geometry.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
      geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
      geometry.computeVertexNormals();
      surfaceGroup.add(new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({vertexColors:true,transparent:true,opacity:.19,side:THREE.DoubleSide,depthWrite:false})));
    }

    // Sampled paths preserve the solver's constraints; arbitrary connections and
    // coil endpoint connections remain explicitly illustrative in the result.
    const vectors=points.map(map);
    const pairs=result.kind==='mixing' ? [[0,2],[1,2]] : vectors.slice(1).map((_,i)=>[i,i+1]);
    const displayPaths=result.chart_display_paths_si || result.chart_paths_si;
    const paths=displayPaths?.length ? displayPaths : pairs.map(([from,to])=>({from,to,points:[points[from],points[to]]}));
    paths.forEach((pathData,i)=>{
      const pathPoints=pathData.points?.map(map);
      if(!pathPoints || pathPoints.length<2)return;
      const curve=new THREE.CurvePath();
      for(let j=0;j<pathPoints.length-1;j++)curve.add(new THREE.LineCurve3(pathPoints[j],pathPoints[j+1]));
      if(curve.getLength()<1e-8)return;
      const path=pathData.dashed ? line(pathPoints,pathData.color || COLORS[i%COLORS.length],1,true)
        : new THREE.Mesh(new THREE.TubeGeometry(curve,Math.max(1,pathPoints.length-1)*2,.035,8,false),new THREE.MeshBasicMaterial({color:pathData.color || COLORS[i%COLORS.length]}));
      statesGroup.add(path);
      if(curve.getLength()>.35){
        const arrow=new THREE.ArrowHelper(curve.getTangent(.65).normalize(),curve.getPoint(.65),.32,pathData.color || COLORS[i%COLORS.length],.19,.12);
        statesGroup.add(arrow);
      }
    });
    points.forEach((point,i)=>{
      const position=vectors[i];
      const color=point.color || COLORS[i%COLORS.length];
      gridGroup.add(line([position,new THREE.Vector3(position.x,0,position.z)],color,.35,true));
      const sphere=new THREE.Mesh(new THREE.SphereGeometry(.12,20,12),new THREE.MeshBasicMaterial({color}));
      sphere.position.copy(position);sphere.userData.index=i;stateMeshes.push(sphere);statesGroup.add(sphere);
      const halo=new THREE.Mesh(new THREE.SphereGeometry(.22,16,12),new THREE.MeshBasicMaterial({color,transparent:true,opacity:.13,depthWrite:false}));
      halo.position.copy(position);statesGroup.add(halo);
      const number=labelSprite(String(i+1),'#ffffff',.37,600);number.position.copy(position).add(new THREE.Vector3(0,.4,0));statesGroup.add(number);
      const button=makeButton('',()=>showState(i,width-235,75,true),false);
      button.setAttribute('aria-label',`Inspect state ${i+1}: ${point.label}`);
      const dot=el('span','bv-three-state-dot');dot.style.background=color;dot.style.color=color;
      button.append(dot,el('span','',`${i+1}. ${point.label}`));
      stateButtons.append(button);
    });
    render();
  }

  function intersect(event) {
    const rect=renderer.domElement.getBoundingClientRect();
    pointer.x=((event.clientX-rect.left)/rect.width)*2-1;
    pointer.y=-((event.clientY-rect.top)/rect.height)*2+1;
    raycaster.setFromCamera(pointer,camera);
    return raycaster.intersectObjects(stateMeshes,false)[0];
  }
  function onPointerMove(event) {
    if(pointerStart&&Math.hypot(event.clientX-pointerStart.x,event.clientY-pointerStart.y)>4) isDragging=true;
    if(isDragging)return;
    const hit=intersect(event);
    renderer.domElement.style.cursor=hit?'pointer':'grab';
    if(hit){
      const rect=root.getBoundingClientRect();
      showState(hit.object.userData.index,event.clientX-rect.left+16,event.clientY-rect.top-40);
    } else if(selected>=0&&!stateButtons.contains(document.activeElement))hideTooltip();
  }
  function onPointerDown(event){pointerStart={x:event.clientX,y:event.clientY};isDragging=false;tooltip.hidden=true;}
  function onPointerUp(event){
    if(!isDragging){const hit=intersect(event);if(hit)showState(hit.object.userData.index,undefined,undefined,true);}
    pointerStart=null;isDragging=false;
  }
  function onKeyDown(event){
    const delta=camera.position.clone().sub(orbit.target);
    const spherical=new THREE.Spherical().setFromVector3(delta);
    let handled=true;
    if(event.key==='ArrowLeft')spherical.theta-=.12;
    else if(event.key==='ArrowRight')spherical.theta+=.12;
    else if(event.key==='ArrowUp')spherical.phi=Math.max(.2,spherical.phi-.12);
    else if(event.key==='ArrowDown')spherical.phi=Math.min(Math.PI*.82,spherical.phi+.12);
    else if(event.key==='+'||event.key==='=')spherical.radius=Math.max(10,spherical.radius*.9);
    else if(event.key==='-')spherical.radius=Math.min(45,spherical.radius*1.1);
    else if(event.key==='Escape'){hideTooltip();return;}
    else handled=false;
    if(handled){event.preventDefault();camera.position.copy(new THREE.Vector3().setFromSpherical(spherical).add(orbit.target));orbit.update();render();}
  }
  function onContextLost(event){event.preventDefault();subtitle.textContent='Graphics context paused. Use the 2D chart or reload to restore 3D.';}
  renderer.domElement.addEventListener('pointermove',onPointerMove);
  renderer.domElement.addEventListener('pointerdown',onPointerDown);
  renderer.domElement.addEventListener('pointerup',onPointerUp);
  renderer.domElement.addEventListener('keydown',onKeyDown);
  renderer.domElement.addEventListener('webglcontextlost',onContextLost);
  orbit.addEventListener('change',render);
  const resizeObserver=new ResizeObserver(resize);
  resizeObserver.observe(container);
  reset();
  buildData(initialResult);
  resize();
  return {
    available:true,
    update:buildData,
    reset,
    resize,
    selectState(index){
      if (index >= 0 && (result.chart_states || result.states)?.[index]) showState(index,width-235,75,false);
      else hideTooltip();
    },
    dispose(){
      if(disposed)return;
      disposed=true;
      resizeObserver.disconnect();
      orbit.removeEventListener('change',render);
      orbit.dispose();
      renderer.domElement.removeEventListener('pointermove',onPointerMove);
      renderer.domElement.removeEventListener('pointerdown',onPointerDown);
      renderer.domElement.removeEventListener('pointerup',onPointerUp);
      renderer.domElement.removeEventListener('keydown',onKeyDown);
      renderer.domElement.removeEventListener('webglcontextlost',onContextLost);
      [plot,gridGroup,surfaceGroup,statesGroup].forEach(cleanupGroup);
      renderer.dispose();
      renderer.forceContextLoss();
      root.remove();
    },
  };
}
