const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {pathToFileURL} = require('node:url');
const THREEPromise = import(pathToFileURL(require.resolve('../public/vendor/three/three.module.min.js')).href);
const source = fs.readFileSync(require.resolve('../public/process-scene.js'),'utf8')
  .replace(/^import .*;\r?\n/gm,'').replace('export function mountProcessScene','function mountProcessScene');

// Exercise real Three.js geometry and the production controller without WebGL.
// Only the renderer, DOM, observer and frame-scheduling boundaries are mocked.
async function harness({reducedMotion=false, webgl=true}={}) {
  const real = await THREEPromise, frames=new Map(), intersections=[], sizes=[], renderers=[];
  let frameId=0;
  class Events {
    constructor(){this.listeners=new Map();}
    addEventListener(name,handler){if(!this.listeners.has(name))this.listeners.set(name,new Set());this.listeners.get(name).add(handler);}
    removeEventListener(name,handler){this.listeners.get(name)?.delete(handler);}
    dispatch(name,event={}){for(const handler of this.listeners.get(name)||[])handler(event);}
  }
  class Element extends Events {
    constructor(tag='div'){super();this.tagName=tag;this.children=[];this.dataset={};this.style={};this.attributes={};this.classList={add(){}};this.clientWidth=640;this.clientHeight=320;}
    append(...nodes){for(const node of nodes){node.parent=this;this.children.push(node);}}
    setAttribute(name,value){this.attributes[name]=String(value);}
    remove(){if(this.parent)this.parent.children=this.parent.children.filter(node=>node!==this);this.parent=null;}
    click(){if(!this.disabled)this.dispatch('click');}
  }
  class Renderer {
    constructor(){if(!webgl)throw Error('WebGL unavailable');this.domElement=new Element('canvas');this.renders=0;renderers.push(this);}
    setPixelRatio(){} setClearColor(){} setSize(){}
    render(scene,camera){this.scene=scene;this.camera=camera;this.renders++;}
    dispose(){this.disposed=true;} forceContextLoss(){this.contextReleased=true;}
  }
  class Orbit extends Events {
    constructor(camera){super();this.camera=camera;this.target=new real.Vector3();this.touches={};}
    update(){this.camera.lookAt(this.target);this.dispatch('change');}
    dispose(){this.disposed=true;}
  }
  const doc=new Events();doc.hidden=false;doc.createElement=tag=>new Element(tag);doc.dispatchEvent=()=>{};
  const media=new Events();media.matches=reducedMotion;
  const context={THREE:{...real,WebGLRenderer:Renderer},OrbitControls:Orbit,document:doc,window:{devicePixelRatio:1,matchMedia:()=>media},
    ResizeObserver:class{constructor(cb){this.cb=cb;sizes.push(this);}observe(){}disconnect(){this.disconnected=true;}},
    IntersectionObserver:class{constructor(cb){this.cb=cb;intersections.push(this);}observe(){}disconnect(){this.disconnected=true;}},
    requestAnimationFrame(cb){frames.set(++frameId,cb);return frameId;},cancelAnimationFrame(id){frames.delete(id);},CustomEvent:class{},
  };
  vm.createContext(context);vm.runInContext(source,context);
  const host=new Element(), api=context.window.PsychroProcessScene;
  const all=predicate=>{const objects=[];renderers[0]?.scene?.traverse(object=>{if(predicate(object))objects.push(object);});return objects;};
  return {host,api,doc,media,frames,intersections,sizes,renderers,all,
    mount(data){return api.mount(host,data);},
    particles(){return all(object=>object.isInstancedMesh);},
    droplets(){return all(object=>object.isInstancedMesh&&!object.instanceColor);},
    buttons(){return host.children.find(node=>node.className==='process-scene-controls')?.children||[];},
    advance(now){const pending=[...frames.values()];frames.clear();pending.forEach(cb=>cb(now));},
  };
}

test('condensate appears only for fresh moisture-removing cooling-coil results',async()=>{
  const h=await harness();const instance=h.mount({kind:'cooling_coil',condensing:true,fresh:true});
  assert.ok(h.droplets().length>0,'A wet cooling coil should show water leaving the air.');
  instance.update({kind:'cooling_coil',condensing:false,fresh:true});
  assert.equal(h.droplets().length,0,'A dry cooling coil cannot show condensate.');
  instance.update({kind:'sensible',heating:false,condensing:true,fresh:true});
  assert.equal(h.droplets().length,0,'Sensible cooling cannot remove moisture.');
  instance.update({kind:'cooling_coil',condensing:true,fresh:false});
  assert.equal(h.droplets().length,0,'Stale results must not animate solved condensate.');
  instance.update({kind:'cooling_coil',condensing:true,fresh:true});
  assert.ok(h.droplets().length>0,'The solved wet state restores its moisture indication.');
  instance.dispose();
});

test('humidification and evaporative cooling show moisture motion only when the solved air gains moisture',async()=>{
  for(const kind of ['humidification','evaporative']) {
    const h=await harness(), instance=h.mount({kind,moistureAdding:false,fresh:true});
    assert.equal(h.droplets().length,0,`${kind} with no moisture addition has no injection animation.`);
    assert.ok(h.particles().length>0,'Air still travels through the equipment.');
    instance.update({kind,moistureAdding:true,fresh:true});
    assert.ok(h.droplets().length>0,`${kind} with solved moisture addition shows its water motion.`);
    instance.update({kind,moistureAdding:true,fresh:false});
    assert.equal(h.droplets().length,0,'Stale results do not show solved moisture addition.');
    instance.update({kind,moistureAdding:false,fresh:true});
    assert.equal(h.droplets().length,0);assert.ok(h.particles().length>0);
    instance.dispose();
  }
});

test('closed mixing branches have no moving particles',async()=>{
  const h=await harness(), instance=h.mount({kind:'mixing',mixingFraction:.5});
  assert.equal(h.particles().length,3,'Two entering streams and one mixed outlet.');
  instance.update({kind:'mixing',mixingFraction:0});
  assert.equal(h.particles().length,2);
  assert.ok(!h.particles().some(object=>object.material.color.getHex()===0xd97706),'Closed Stream A has no particles.');
  instance.update({kind:'mixing',mixingFraction:1});
  assert.equal(h.particles().length,2);
  assert.ok(!h.particles().some(object=>object.material.color.getHex()===0x2563eb),'Closed Stream B has no particles.');
  instance.dispose();
});

test('reduced motion, pause, stale inputs and visibility stop frame scheduling',async()=>{
  const h=await harness({reducedMotion:true}), instance=h.mount({kind:'wheel',fresh:true});
  assert.equal(h.frames.size,0);
  assert.equal(h.buttons()[0].textContent,'Play flow');
  h.buttons()[0].click();assert.equal(h.frames.size,1,'An explicit play action may enable motion.');
  h.buttons()[0].click();assert.equal(h.frames.size,0);
  h.buttons()[0].click();assert.equal(h.frames.size,1);
  instance.update({kind:'wheel',fresh:false});assert.equal(h.frames.size,0);assert.equal(h.buttons()[0].disabled,true);
  instance.update({kind:'wheel',fresh:true});assert.equal(h.frames.size,1);
  h.intersections[0].cb([{isIntersecting:false}]);assert.equal(h.frames.size,0);
  h.intersections[0].cb([{isIntersecting:true}]);assert.equal(h.frames.size,1);
  h.doc.hidden=true;h.doc.dispatch('visibilitychange');assert.equal(h.frames.size,0);
  h.doc.hidden=false;h.doc.dispatch('visibilitychange');assert.equal(h.frames.size,1);
  h.media.matches=true;h.media.dispatch('change');assert.equal(h.frames.size,0);
  instance.dispose();
});

test('wheel has a face-on circular rotor while both air streams remain distinct',async()=>{
  const h=await harness(), instance=h.mount({kind:'wheel'});
  const rotors=h.all(object=>object.isGroup&&object.children.some(child=>child.geometry?.type==='TorusGeometry'&&child.geometry.parameters.radius===1.7));
  assert.equal(rotors.length,1);
  const rotor=rotors[0], camera=h.renderers[0].camera;
  assert.ok(camera.position.z/Math.hypot(camera.position.x,camera.position.y,camera.position.z)>.98,'Reset view exposes the circular face.');
  const particleColors=h.particles().map(object=>object.material.color.getHex());
  assert.deepEqual(particleColors.sort(),[0x2563eb,0xd97706].sort());
  h.advance(100);h.advance(150);assert.ok(rotor.rotation.z>0,'The rotor rotates about its visible face.');
  const stopped=rotor.rotation.z;h.buttons()[0].click();h.advance(200);assert.equal(rotor.rotation.z,stopped);
  instance.dispose();
});

test('repeated mounts reuse the scene, preserve orbit and clean up every lifecycle resource',async()=>{
  const h=await harness(), instance=h.mount({kind:'mixing',mixingFraction:.3});
  h.buttons().find(node=>node.textContent==='Rotate right').click();
  const camera=h.renderers[0].camera, oldPosition=camera.position.clone();
  assert.equal(h.mount({kind:'mixing',mixingFraction:.7}),instance);
  assert.ok(camera.position.distanceTo(oldPosition)<1e-9,'Changing a mixing share preserves the chosen view.');
  assert.equal(h.renderers.length,1);assert.equal(h.host.dataset.sceneReady,'true');
  instance.dispose();instance.dispose();
  assert.equal(h.frames.size,0);assert.equal(h.host.children.length,0);assert.equal(h.host.dataset.sceneReady,undefined);
  assert.ok(h.sizes[0].disconnected&&h.intersections[0].disconnected);
  assert.ok(h.renderers[0].disposed&&h.renderers[0].contextReleased);
  assert.equal(h.doc.listeners.get('visibilitychange').size,0);assert.equal(h.media.listeners.get('change').size,0);
});

test('unavailable or lost WebGL restores the schematic fallback contract',async()=>{
  const unavailable=await harness({webgl:false});
  assert.equal(unavailable.mount({kind:'mixing'}),null);
  assert.equal(unavailable.host.dataset.sceneReady,undefined);assert.equal(unavailable.host.children.length,0);
  assert.equal(unavailable.host.style.visibility,'hidden','The unavailable scene overlay cannot cover the fallback.');
  const h=await harness(), instance=h.mount({kind:'wheel'});
  assert.notEqual(h.host.style.visibility,'hidden','A successfully drawn scene is visible.');
  h.renderers[0].domElement.dispatch('webglcontextlost',{preventDefault(){}});
  assert.equal(h.host.dataset.sceneReady,undefined);assert.equal(instance.available,false);assert.equal(h.frames.size,0);
  assert.equal(h.host.style.visibility,'hidden','Hide the host background as well as its canvas after context loss.');
  h.mount({kind:'wheel'});
  assert.equal(h.host.style.visibility,'hidden','Later result updates cannot uncover the failed overlay.');
  instance.dispose();
  assert.equal(h.host.style.visibility,'hidden','An empty disposed overlay cannot cover the fallback.');
  const restored=h.mount({kind:'mixing'});
  assert.notEqual(h.host.style.visibility,'hidden','A recreated healthy scene becomes visible again.');
  assert.equal(h.host.dataset.sceneReady,'true');
  restored.dispose();
});
