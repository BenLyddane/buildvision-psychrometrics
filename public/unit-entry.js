/* Explicit units can be typed without changing the chosen display units. */
(() => {
  'use strict';
  const helper = () => typeof window !== 'undefined' ? window.PsychroInputUnits : require('./input-units.js');
  const aliases = {
    c:'°C', celsius:'°C', centigrade:'°C', f:'°F', fahrenheit:'°F', k:'K', kelvin:'K', r:'°R', rankine:'°R',
    '%':'%', percent:'%', '%rh':'%', rh:'%', fraction:'fraction',
    'kg/kg':'kg/kg', 'lb/lb':'lb/lb', 'g/kg':'g/kg', 'gr/lb':'grains/lb', 'grain/lb':'grains/lb', 'grains/lb':'grains/lb',
    'kj/kg':'kJ/kg', 'j/kg':'J/kg', 'btu/lb':'Btu/lb',
    'm3/kg':'m³/kg', 'ft3/lb':'ft³/lb', 'kg/m3':'kg/m³', 'lb/ft3':'lb/ft³',
    kpa:'kPa', pa:'Pa', hpa:'hPa', bar:'bar', psi:'psi', inhg:'inHg', atm:'atm',
    m:'m', ft:'ft', feet:'ft', meters:'m', metres:'m',
    'kg/s':'kg/s', 'kg/h':'kg/h', 'lb/s':'lb/s', 'lb/min':'lb/min', 'lb/h':'lb/h',
  };
  const key = text => text.toLowerCase().replace(/\bdry\s*air\b/g,'').replace(/degrees?|deg\.?/g,'').replace(/[°\s]/g,'').replace(/³|\^3/g,'3');
  function parse(text, property, system, displayUnit) {
    const units=helper(), target=displayUnit || units.nativeUnit(property,system);
    if(!units.options(property).includes(target))throw new Error('Choose a compatible display unit.');
    const raw=String(text??'').trim();
    if(!raw)throw new Error('Enter a value.');
    const match=raw.match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(.*?)$/i);
    if(!match)throw new Error('Enter a number, optionally followed by a unit.');
    const explicit=Boolean(match[2]);
    const source=explicit?aliases[key(match[2])]:target;
    if(!source || !units.options(property).includes(source))throw new Error(`Use ${units.options(property).join(', ')} for this property.`);
    const value=units.convert(match[1],property,source,target),bounds=units.bounds(property,target);
    // An entry can fit the chosen display unit and still be out of range in the calculation unit.
    const native=units.nativeUnit(property,system);
    if(native!==target)units.convert(value,property,target,native);
    const tolerance=bound=>Math.max(1e-12,Math.abs(bound)*1e-12);
    if(bounds.min!=null && (bounds.exclusiveMin?value<=bounds.min:value<bounds.min-tolerance(bounds.min)))throw new Error(`Enter ${bounds.exclusiveMin?'more than':'at least'} ${bounds.min} ${target}.`);
    if(bounds.max!=null && value>bounds.max+tolerance(bounds.max))throw new Error(`Enter no more than ${bounds.max} ${target}.`);
    return {value,unitLabel:target,sourceUnit:source,converted:source!==target,explicitUnit:explicit};
  }
  const selector='#state-inputs input[data-field="firstValue"],#state-inputs input[data-field="value"]';
  function inputContext(input) {
    const api=window.PsychroApp,property=input.dataset.property;
    const displayUnit=input.closest('.input-with-unit')?.querySelector('[data-state-unit]')?.value;
    return {property,system:api.getSnapshot().units,displayUnit};
  }
  function read(input) {
    const {property,system,displayUnit}=inputContext(input);
    if(!input.value.trim()) {input.setCustomValidity('');input.removeAttribute('aria-invalid');return '';}
    try {
      const parsed=parse(helper().readDisplayValue(input),property,system,displayUnit);
      input.setCustomValidity('');input.removeAttribute('aria-invalid');return parsed.value;
    } catch(error) {
      input.setCustomValidity(error.message);input.setAttribute('aria-invalid','true');return '';
    }
  }
  let mounted=false;
  function mount() {
    if(mounted||!window.PsychroApp||!helper())return;
    mounted=true;
    function decorate() {
      document.querySelectorAll(selector).forEach(input=>{
        input.type='text';input.inputMode='decimal';input.autocomplete='off';input.spellcheck=false;
        input.classList.add('unit-entry-input');input.dataset.unitEntry='true';
        const property=input.dataset.property;
        const example=['dry_bulb','wet_bulb','dew_point'].includes(property)?'75 F or 24 C':property==='relative_humidity'?'50% or 0.5 fraction':property==='humidity_ratio'?'65 gr/lb or 9 g/kg':`a value in ${helper().options(property).join(' or ')}`;
        input.title=`Enter a number or ${example}.`;
        read(input);
      });
    }
    function commit(input) {
      if(!input?.matches?.(selector)||input.disabled)return;
      const value=read(input);
      if(value===''||!input.validity.valid)return;
      helper().setDisplayValue(input,value);
    }
    document.addEventListener('input',event=>{if(event.target.matches(selector)){helper().clearDisplayValue(event.target);read(event.target);}},true);
    document.addEventListener('change',event=>commit(event.target),true);
    document.addEventListener('focusout',event=>commit(event.target),true);
    document.addEventListener('keydown',event=>{if(event.key==='Enter')commit(event.target);},true);
    document.addEventListener('psychro:inputs',decorate);
    decorate();
  }
  const api={parse,read};
  if(typeof window!=='undefined') {
    window.PsychroUnitEntry=api;
    document.addEventListener('psychro:ready',mount,{once:true});
    if(window.PsychroApp)mount();
  }
  if(typeof module!=='undefined'&&module.exports)module.exports={parse};
})();
