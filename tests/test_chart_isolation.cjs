const test = require('node:test');
const assert = require('node:assert/strict');
const {chartZoomSlot,scopeChartSvg} = require('../public/chart-interactions.js');

test('embedded equation charts keep zoom controls local while workspace and shared charts use their toolbars',()=>{
  const slot={},panel={querySelector:()=>slot};
  for(const id of ['chart-view','shared-chart'])assert.equal(chartZoomSlot({id,closest:()=>panel}),slot);
  for(const id of ['equation-psychrometric-chart','another-inline-chart']){
    let ancestorReads=0;
    assert.equal(chartZoomSlot({id,closest:()=>{ancestorReads++;return panel;}}),null);
    assert.equal(ancestorReads,0);
  }
  assert.equal(chartZoomSlot({id:'shared-chart',closest:()=>null}),undefined);
});

test('simultaneous charts keep independent saturation clips, arrows and accessible descriptions',()=>{
  const svg='<svg aria-labelledby="chart-title chart-desc" aria-describedby="chart-desc external-help"><title id="chart-title">Title</title><desc id="chart-desc">Description</desc><defs><clipPath id="air-envelope"><path d="M0 0L10 10"/></clipPath><marker id="flow-arrow"/></defs><g id="chart-plot" clip-path="url(#air-envelope)"><path stroke="#3F31DE" marker-end="url(#flow-arrow)"/><use href="#flow-arrow"/><use xlink:href="#flow-arrow"/></g></svg>';
  const first=scopeChartSvg(svg,'chart-1-'),second=scopeChartSvg(svg,'chart-2-');
  for(const [result,prefix] of [[first,'chart-1-'],[second,'chart-2-']]){
    assert.ok(result.includes(`id="${prefix}air-envelope"`));
    assert.ok(result.includes(`clip-path="url(#${prefix}air-envelope)"`));
    assert.ok(result.includes(`marker-end="url(#${prefix}flow-arrow)"`));
    assert.ok(result.includes(`href="#${prefix}flow-arrow"`));
    assert.ok(result.includes(`xlink:href="#${prefix}flow-arrow"`));
    assert.ok(result.includes(`aria-labelledby="${prefix}chart-title ${prefix}chart-desc"`));
    assert.ok(result.includes(`aria-describedby="${prefix}chart-desc external-help"`));
    assert.match(result,/stroke="#3F31DE"/);
    assert.match(result,/d="M0 0L10 10"/);
  }
  assert.doesNotMatch(first,/chart-2-/);assert.doesNotMatch(second,/chart-1-/);
  assert.match(svg,/id="air-envelope"/,'source SVG export stays unchanged');
});

test('SVG scoping supports single-quoted references and leaves remote references unchanged',()=>{
  const result=scopeChartSvg(`<svg><path id='path'/><use href='#path'/><g style="clip-path:url('#path');fill:url(https://example.test/art.svg#paint)"/></svg>`,'scope-');
  assert.match(result,/id='scope-path'/);assert.match(result,/href='#scope-path'/);
  assert.ok(result.includes("url('#scope-path')"));assert.ok(result.includes('url(https://example.test/art.svg#paint)'));
});

test('hover guides use the same scoped plot and saturation references as the displayed SVG',()=>{
  const fs=require('node:fs'),vm=require('node:vm');
  const source=fs.readFileSync(require.resolve('../public/chart-interactions.js'),'utf8');
  const handler=source.slice(source.indexOf('    function dewPointGuide('),source.indexOf('    function showReference('));
  const appended=[],attributes={},element={classList:{add(){}},setAttribute:(key,value)=>{attributes[key]=value;}};
  const context={geometry:{left:10,top:20,width:100,height:200,humidityRatioMax:.04},chartPrefix:'chart-12-',
    document:{createElementNS:()=>element},plot:{append:value=>appended.push(value)}};
  vm.createContext(context);vm.runInContext(handler,context);
  context.dewPointGuide({dataset:{humidityRatioSi:.01}});
  assert.equal(appended[0],element);
  assert.equal(attributes['clip-path'],'url(#chart-12-plot-clip)');
  assert.match(element.innerHTML,/clip-path="url\(#chart-12-air-envelope\)"/);
  assert.match(element.innerHTML,/d="M10,170 H110"/);
});

test('SVG scoping does not rename application data attributes',()=>{
  assert.equal(scopeChartSvg('<g data-id="point" id="marker"></g>','test-'),'<g data-id="point" id="test-marker"></g>');
});
