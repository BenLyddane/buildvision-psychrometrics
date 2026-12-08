const test = require('node:test');
const assert = require('node:assert/strict');
const {parsePolyline, clipPolyline, nearestOnPolyline, nearestCurve} = require('../public/chart-interactions.js');

const close = (actual, expected, tolerance = 1e-9) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);

test('generated SVG polylines and axis paths retain absolute physical coordinates', () => {
  assert.deepEqual(parsePolyline('M100,200 L150,175 L200,125'), [[100,200],[150,175],[200,125]]);
  assert.deepEqual(parsePolyline('M100 200 H300 V75'), [[100,200],[300,200],[300,75]]);
  assert.deepEqual(parsePolyline('M100,200 h25 v-6 l-10,-4'), [[100,200],[125,200],[125,194],[115,190]]);
  assert.deepEqual(parsePolyline('m10 20 5 -5 10 0'), [[10,20],[15,15],[25,15]]);
  assert.deepEqual(parsePolyline('M-1.5e1,.25 L.5,-2.5e-1'), [[-15,.25],[.5,-.25]]);
});

test('nearest point uses the visible line segment rather than a sample vertex', () => {
  const point = nearestOnPolyline([[0,0],[100,0],[100,100]], {x:49,y:3});
  close(point.x,49);close(point.y,0);close(point.distance,3);
  const corner = nearestOnPolyline([[0,0],[100,0],[100,100]], {x:103,y:-4});
  close(corner.x,100);close(corner.y,0);close(corner.distance,5);
});

test('polyline endpoints are clamped and zero-length segments remain finite', () => {
  const point = nearestOnPolyline([[10,10],[10,10],[20,10]], {x:4,y:2});
  close(point.x,10);close(point.y,10);close(point.distance,10);
  const repeated = nearestOnPolyline([[10,10],[10,10]], {x:13,y:14});
  close(repeated.x,10);close(repeated.y,10);close(repeated.distance,5);
  assert.equal(nearestOnPolyline([], {x:0,y:0}),null);
});

test('hit tolerance includes its boundary and rejects farther points', () => {
  assert.ok(nearestOnPolyline([[0,0],[100,0]], {x:50,y:7},7));
  assert.equal(nearestOnPolyline([[0,0],[100,0]], {x:50,y:7.01},7),null);
  assert.ok(nearestOnPolyline([[0,0],[100,0]], {x:50,y:0},0));
  assert.equal(nearestOnPolyline([[0,0],[100,0]], {x:50,y:.01},0),null);
});

test('crossing curves resolve by proximity independently of SVG painting order', () => {
  const horizontal = {id:'humidity',points:[[0,0],[100,0]]};
  const diagonal = {id:'enthalpy',points:[[0,-50],[100,50]]};
  for (const curves of [[horizontal,diagonal],[diagonal,horizontal]]) {
    assert.equal(nearestCurve(curves,{x:60,y:1},7).curve,horizontal);
    assert.equal(nearestCurve(curves,{x:60,y:9},7).curve,diagonal);
  }
});

test('intersection ties preserve the previous curve without masking a closer line', () => {
  const horizontal = {points:[[0,0],[100,0]]};
  const vertical = {points:[[50,-50],[50,50]]};
  assert.equal(nearestCurve([horizontal,vertical],{x:50,y:0},7,vertical).curve,vertical);
  assert.equal(nearestCurve([vertical,horizontal],{x:50,y:0},7,horizontal).curve,horizontal);
  assert.equal(nearestCurve([horizontal,vertical],{x:51,y:3},7,horizontal).curve,vertical);
});

test('hidden layers and clipped geometry cannot capture a hover', () => {
  const hidden = {visible:false,points:[[0,0],[100,0]]};
  const clipped = {points:[[0,1],[100,1]],id:'above-saturation'};
  const visible = {visible:true,points:[[0,3],[100,3]],id:'visible'};
  const visited=[];
  const hit = nearestCurve([hidden,clipped,visible],{x:50,y:0},7,null,(point,curve)=>{
    visited.push({point,curve});
    return curve !== clipped;
  });
  assert.equal(hit.curve,visible);
  close(hit.point.distance,3);
  assert.ok(visited.some(({point,curve})=>curve===clipped && point.y===1));
  assert.ok(visited.every(({curve})=>curve!==hidden));
  assert.equal(nearestCurve([hidden,clipped],{x:50,y:0},7,null,()=>false),null);
});

test('the same screen distance selects the same curve across zoom and letterboxing', () => {
  const reference = {points:[[0,0],[100,0]]};
  for (const scale of [.25,.5,1,2,4]) {
    const translate = {x:123,y:81};
    const toChart = point=>({x:(point.x-translate.x)/scale,y:(point.y-translate.y)/scale});
    const screen = {x:translate.x+50*scale,y:translate.y+6};
    const hit = nearestCurve([reference],toChart(screen),7/scale);
    assert.equal(hit.curve,reference);
    close(hit.point.distance*scale,6);
    assert.equal(nearestCurve([reference],toChart({...screen,y:translate.y+8}),7/scale),null);
  }
});

test('empty and remote references leave the chart unhighlighted', () => {
  assert.equal(nearestCurve([],{x:50,y:50},7),null);
  assert.equal(nearestCurve([{points:[]}],{x:50,y:50},7),null);
  assert.equal(nearestCurve([{points:[[0,0],[100,0]]}],{x:50,y:50},7),null);
});

const box = {left:0, top:0, width:100, height:100};
const endpoints = points => [points[0], points[points.length - 1]];

test('rectangle clipping retains exact edge intersections in both directions', () => {
  assert.deepEqual(clipPolyline([[0,0],[100,100]], {...box,height:50}), [[0,0],[50,50]]);
  assert.deepEqual(clipPolyline([[100,100],[0,0]], {...box,height:50}), [[50,50],[0,0]]);
  assert.deepEqual(clipPolyline([[-100,50],[200,50]], box), [[0,50],[100,50]]);
  assert.deepEqual(clipPolyline([[50,-100],[50,200]], box), [[50,0],[50,100]]);
  assert.deepEqual(clipPolyline([[-10,-10],[-5,100]], box), []);
});

test('saturation intersection remains hoverable when unconstrained nearest point is outside', () => {
  const edge = [[0,100],[100,0]];
  assert.deepEqual(clipPolyline([[0,0],[100,100]], box, edge), [[50,50],[100,100]]);
  assert.deepEqual(clipPolyline([[100,100],[0,0]], box, edge), [[100,100],[50,50]]);
  assert.deepEqual(clipPolyline([[20,0],[20,100]], box, edge), [[20,80],[20,100]]);
  assert.deepEqual(clipPolyline([[20,100],[20,0]], box, edge), [[20,100],[20,80]]);
});

test('piecewise saturation clipping handles curved boundaries and exact vertices', () => {
  const edge = [[0,100],[25,80],[50,50],[75,20],[100,0]];
  const forward = clipPolyline([[0,60],[100,60]], box, edge);
  close(forward[0][0], 125/3);close(forward[0][1],60);
  assert.deepEqual(forward[forward.length - 1],[100,60]);
  const reverse = clipPolyline([[100,60],[0,60]], box, edge);
  close(reverse[reverse.length - 1][0],125/3);
  assert.deepEqual(reverse[0],[100,60]);
  for (const x of [50,100]) {
    const clipped = endpoints(clipPolyline([[x,-10],[x,110]],box,edge));
    close(clipped[0][0],x);close(clipped[0][1],100-x);
    close(clipped[1][0],x);close(clipped[1][1],100);
  }
});

test('clipping preserves disconnected regions and separate source subpaths', () => {
  const edge = [[0,0],[25,100],[50,0],[75,100],[100,0]];
  const result = clipPolyline([[0,50],[100,50]],box,edge);
  assert.equal(result.filter(point=>point===null).length,2);
  assert.deepEqual(result,[[0,50],[12.5,50],null,[37.5,50],[50,50],[62.5,50],null,[87.5,50],[100,50]]);
  assert.deepEqual(clipPolyline([[0,25],[25,25],null,[75,75],[100,75]],box),[[0,25],[25,25],null,[75,75],[100,75]]);
  assert.deepEqual(clipPolyline([[0,25],[150,25],[150,75],[0,75]],box),[[0,25],[100,25],null,[100,75],[0,75]]);
});

test('coincident, zero-length and fully clipped geometry stays finite', () => {
  const edge = [[0,100],[100,0]];
  assert.deepEqual(clipPolyline([[0,100],[100,0]],box,edge),[[0,100],[100,0]]);
  assert.deepEqual(clipPolyline([[50,50],[50,50]],box,edge),[[50,50],[50,50]]);
  assert.deepEqual(clipPolyline([[50,20],[50,20]],box,edge),[]);
  assert.deepEqual(clipPolyline([[0,0],[100,0]],box,[[0,50],[100,50]]),[]);
  assert.deepEqual(clipPolyline([],box,edge),[]);
});


test('hover reaches visible clipped endpoints without selecting clipped-away line segments', () => {
  const curve = {points:clipPolyline([[0,0],[100,100]], {left:0,top:0,width:100,height:50})};
  const hit = nearestCurve([curve],{x:55,y:49},7);
  assert.equal(hit.curve,curve);
  close(hit.point.x,50);close(hit.point.y,50);
  assert.equal(nearestCurve([curve],{x:60,y:60},7),null);
});
