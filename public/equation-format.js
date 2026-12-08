/* Keep equation values legible without hiding small quantities or typed precision. */
(function(root,factory){
  'use strict';
  const format=factory();
  if(typeof module!=='undefined'&&module.exports)module.exports=format;
  else root.PsychroEquationFormat=format;
})(typeof window!=='undefined'?window:globalThis,()=>{
  'use strict';
  function number(value){
    if(value==null||String(value).trim()==='')return '';
    const numeric=Number(value);
    if(!Number.isFinite(numeric))return String(value);
    if(numeric===0)return '0';
    const magnitude=Math.abs(numeric);
    if(magnitude<.0001)return numeric.toExponential(3).replace(/\.?(0+)(?=e)/,'');
    return numeric.toLocaleString('en-US',magnitude<1?{maximumSignificantDigits:4}:{maximumFractionDigits:2});
  }
  function inputText(value){
    if(value==null||String(value).trim()==='')return '';
    const numeric=Number(value);
    if(!Number.isFinite(numeric))return String(value);
    if(Object.is(numeric,-0))return '0';
    if(typeof value==='string')return value;
    return String(Number(numeric.toPrecision(12)));
  }
  return{number,inputText};
});
