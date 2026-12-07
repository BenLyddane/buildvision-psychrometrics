/* One sourced reference powers the equation library and contextual chart help. */
(() => {
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const education = window.PsychroEducation = {definitions: {}, equations: [], ready: null};
  education.ready = fetch('/api/methodology').then(response => {
    if (!response.ok) throw new Error('Equation reference is temporarily unavailable.');
    return response.json();
  }).then(data => {
    education.definitions = data.definitions;
    education.equations = data.equations;
    const section = document.getElementById('equations');
    if (section) {
      const groups = [...new Set(data.equations.map(equation => equation.group))];
      section.classList.add('equation-section');
      section.innerHTML = `<div class="equation-heading"><div><span class="eyebrow small">THE EQUATION LIBRARY</span><h2>${escape(data.title)}</h2></div><p>${escape(data.introduction)}</p></div><div class="equation-tools"><label for="equation-search">Find an equation</label><input id="equation-search" type="search" placeholder="Try enthalpy, mixing, or wet bulb" autocomplete="off"><span class="equation-count">${data.equations.length} equation groups</span></div><div class="equation-groups">${groups.map((group,index) => `<section class="equation-group" data-equation-group><div class="equation-group-label"><span>${String(index + 1).padStart(2, '0')}</span><h3>${escape(group)}</h3></div><div class="equation-cards">${data.equations.filter(equation => equation.group === group).map(equation => `<details class="equation-card" id="equation-${equation.id}" data-equation-search="${escape([equation.title,equation.group,equation.note,equation.symbols].join(' ').toLowerCase())}"><summary><span>${escape(equation.title)}</span><span class="equation-expand" aria-hidden="true">+</span></summary><div class="equation-card-content"><div class="equation-formulas">${equation.formula.map(line => `<p>${escape(line)}</p>`).join('')}</div><p class="equation-symbols">${escape(equation.symbols)}</p><p class="equation-note">${escape(equation.note)}</p></div></details>`).join('')}</div></section>`).join('')}</div><p class="equation-empty" hidden>No equations match that search. Try a parameter name or clear the search.</p><div class="equation-basis"><span>${escape(data.version)}</span><p>${escape(data.basis)}</p><div>${data.sources.map(source => `<a href="${escape(source.url)}" target="_blank" rel="noopener">${escape(source.label)} ↗</a>`).join('')}</div></div>`;
      section.querySelector('#equation-search').addEventListener('input', event => {
        const query = event.target.value.trim().toLowerCase();
        let count = 0;
        section.querySelectorAll('[data-equation-search]').forEach(card => { const matched = card.dataset.equationSearch.includes(query); card.hidden = !matched; if (matched) count++; });
        section.querySelectorAll('[data-equation-group]').forEach(group => { group.hidden = ![...group.querySelectorAll('[data-equation-search]')].some(card => !card.hidden); });
        section.querySelector('.equation-empty').hidden = count !== 0;
        section.querySelector('.equation-count').textContent = `${count} equation groups`;
      });
      const revealEquation = () => {
        const target = /^#equation-[a-z-]+$/.test(location.hash) ? document.getElementById(location.hash.slice(1)) : null;
        if (target) {
          target.open = true;
          let ancestor = target.parentElement;
          while (ancestor) { if (ancestor.tagName === 'DETAILS') ancestor.open = true; ancestor = ancestor.parentElement; }
          target.scrollIntoView({block:'center'});
        }
      };
      window.addEventListener('hashchange', revealEquation);
      revealEquation();
    }
    document.dispatchEvent(new CustomEvent('psychro-education-ready'));
    return data;
  }).catch(error => {
    const section = document.getElementById('equations');
    if (section) section.innerHTML = `<p class="equation-error">${escape(error.message)} <a href="https://psychrometrics.github.io/psychrolib/api_docs.html" target="_blank" rel="noopener">Read the PsychroLib reference.</a></p>`;
    return null;
  });
})();
