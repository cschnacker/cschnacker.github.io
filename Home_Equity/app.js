(() => {
  const $ = id => document.getElementById(id);
  const data = globalThis.PlannerData;
  const config = globalThis.PlannerConfig;
  const { calculatePlan, compareLoans, planMove, purchaseMonth, purchaseRate, scenarios } = globalThis.PlannerCalculations;
  const loanLabels = Object.fromEntries(scenarios);
  const fields = {
    baseline: [['price', 'Home value', '$'], ['down', 'Down payment / equity', '$'],
      ['rate', 'Interest rate', '%'], ['years', 'Loan term (years)'], ['start', 'First payment month', 'month']],
    costs: [['taxes', 'Property tax / year', '$'], ['insurance', 'Insurance / year', '$'],
      ['taxGrowth', 'Annual tax growth', '%'], ['insuranceGrowth', 'Annual insurance growth', '%'],
      ['appreciation', 'Annual home appreciation', '%']],
    sale: [['sale', 'Sale month', 'month'], ['salePrice', 'Selling price (optional override)', '$'], ['sellingCost', 'Selling costs', '%'],
      ['horizon', 'Projection years']],
    'fast-fields': [['fastMonth', 'First extra payment month (optional)', 'month'],
      ['fastExtra', 'Extra principal / month', '$'], ['fastGrowth', 'Annual extra payment growth', '%'],
      ['fastLump', 'One-time extra principal', '$'], ['fastLumpMonth', 'One-time payment month (optional)', 'month']],
    'modify-fields': [['modifyMonth', 'First modified payment month', 'month'], ['modifyRate', 'Revised rate', '%'],
      ['modifyYears', 'Remaining term (years)'], ['modifyPayment', 'Monthly P&I override', '$']],
    'refi-fields': [['refiMonth', 'First refinance payment month', 'month'], ['refiRate', 'New interest rate', '%'],
      ['refiYears', 'New term (years)'], ['refiFees', 'Total refinance fees', '$'],
      ['refiCash', 'Extra paydown (+) or cash out (−)', '$'], ['refiFinance', 'Roll fees into new loan', 'check']]
  };
  const propertyFields = [['month', 'Purchase month (optional)', 'month'], ['price', 'Purchase price', '$'],
    ['down', 'Additional cash down payment', '$'], ['cashOut', 'Cash to keep from sale', '$'],
    ['rate', 'Mortgage rate (optional)', '%'], ['years', 'Loan term (optional, years)'],
    ['fees', 'Purchase closing costs', '$'], ['taxes', 'Property tax / year (optional)', '$'], ['insurance', 'Insurance / year (optional)', '$'],
    ['appreciation', 'Annual appreciation', '%'], ['sale', 'Future sale month (optional)', 'month'],
    ['sellingCost', 'Selling costs', '%'], ['carry', 'Roll over remaining sale proceeds', '%']];
  const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: config.currency, maximumFractionDigits: 0 });
  const exactCurrency = new Intl.NumberFormat('en-US', { style: 'currency', currency: config.currency });
  const money = value => value == null ? '—' : currency.format(value);
  const cents = value => value == null ? '—' : exactCurrency.format(value);
  const rateLabel = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
  const termLabel = months => {
    const years = Math.floor(months / 12);
    const remaining = months % 12;
    return [years && years + ' yr', remaining && remaining + ' mo'].filter(Boolean).join(' ');
  };
  const dateLabel = value => value ? new Date(value + '-01T00:00:00').toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : '—';
  const node = (tag, value, css) => {
    const el = document.createElement(tag);
    if (value != null) el.textContent = value;
    if (css) el.className = css;
    return el;
  };
  const controls = {};
  function createField(key, title, unit, id, constraint = key) {
    const label = node('label', null, unit === 'check' ? 'wide' : '');
    const input = node('input');
    input.id = id;
    input.name = key;
    if (unit === 'check') {
      input.type = 'checkbox';
      label.classList.add('check');
    } else if (unit === 'month') Object.assign(input, { type: 'month', min: '1000-01', max: '9899-12' });
    else {
      const [min, max, integer] = data.bounds[constraint] ?? [0, 1e9];
      Object.assign(input, { type: 'number', min, max, step: integer ? '1' : 'any', inputMode: integer ? 'numeric' : 'decimal' });
    }
    const fieldName = node('span', title);
    if (unit === '$' || unit === '%') {
      const control = node('span', null, 'field-control ' + (unit === '$' ? 'prefix' : 'suffix'));
      const symbol = node('span', unit);
      symbol.setAttribute('aria-hidden', 'true');
      control.append(input, symbol);
      label.append(fieldName, control);
    } else if (unit === 'check') label.append(input, fieldName);
    else label.append(fieldName, input);
    return { label, input };
  }
  for (const [section, definitions] of Object.entries(fields)) {
    for (const [key, title, unit] of definitions) {
      const { label, input } = createField(key, title, unit, 'input-' + key);
      if (key === 'salePrice') {
        const hint = node('small', null, 'field-hint');
        hint.id = 'sale-price-hint';
        input.setAttribute('aria-describedby', hint.id);
        label.append(hint);
      }
      $(section).append(label);
      controls[key] = input;
      input.addEventListener('input', readInput);
    }
  }

  let db;
  let model;
  let moveModel;
  let view = 'overview';
  let chartActive = null;
  let moveChartActive = null;
  let pendingAction;
  const notice = message => {
    $('notice').textContent = message;
    $('notice').hidden = !message;
  };
  try { db = data.load(); }
  catch {
    db = data.blank();
    notice('Saved data could not be loaded. Import a backup to recover your plans.');
  }
  let inputs = db.draft ?? config.example();
  function persist(next, message = 'Saved on this device') {
    db = next;
    try {
      data.save(db);
      $('save-status').textContent = message;
    } catch {
      $('save-status').textContent = 'Browser storage unavailable';
      notice('Changes are available in this session. Export a backup before closing the planner.');
    }
  }
  function syncForm() {
    for (const [key, input] of Object.entries(controls)) {
      if (input.type === 'checkbox') input.checked = inputs[key];
      else input.value = inputs[key];
    }
  }
  function updateDraft(values) {
    inputs = values;
    chartActive = null;
    moveChartActive = null;
    persist({ ...db, draft: values });
    syncForm();
    renderPropertyInputs();
    render();
  }
  const readValue = input => input.type === 'checkbox' ? input.checked
    : input.type === 'number' && input.value !== '' ? +input.value : input.value;
  function readInput({ target }) {
    inputs = { ...inputs, [target.name]: readValue(target) };
    persist({ ...db, draft: inputs });
    $('apply-message').hidden = true;
    chartActive = null;
    moveChartActive = null;
    render();
  }

  function renderPropertyInputs(openIndex) {
    const existing = Array.from($('future-properties').children, details => details.open);
    $('future-properties').replaceChildren(...inputs.properties.map((property, index) => {
      const details = node('details', null, 'property');
      details.open = index === openIndex || (existing[index] ?? false);
      const fields = node('div', null, 'fields wide-fields');
      for (const [key, title, unit] of propertyFields) {
        const { label, input } = createField(key, title, unit, 'property-' + index + '-' + key, key === 'down' ? 'purchaseDown' : key);
        input.value = property[key];
        if (key === 'carry') {
          const control = label.children[1];
          const pair = node('span', null, 'rollover-pair');
          const amount = node('output', '—', 'rollover-amount');
          amount.id = input.id + '-amount';
          amount.setAttribute('for', input.id);
          amount.setAttribute('aria-label', 'Equity rolled over in dollars');
          control.replaceWith(pair);
          pair.append(control, amount);
        }
        if (['month', 'rate', 'years', 'taxes', 'insurance'].includes(key)) {
          const hint = node('small', null, 'field-hint');
          hint.id = input.id + '-hint';
          input.setAttribute('aria-describedby', hint.id);
          label.append(hint);
        }
        input.addEventListener('input', () => {
          const properties = inputs.properties.slice();
          properties[index] = { ...properties[index], [key]: readValue(input) };
          inputs = { ...inputs, properties };
          persist({ ...db, draft: inputs });
          moveChartActive = null;
          render();
        });
        fields.append(label);
      }
      const remove = node('button', 'Remove property', 'danger');
      remove.type = 'button';
      remove.addEventListener('click', () => ask('Remove future home ' + (index + 1) + '?',
        'This removes its purchase and sale from the current draft.', 'Remove property',
        () => updateDraft({ ...inputs, properties: inputs.properties.filter((_, i) => i !== index) })));
      const actions = node('div', null, 'property-actions');
      actions.append(remove);
      details.append(node('summary'), fields, actions);
      return details;
    }));
    $('add-property').disabled = inputs.properties.length >= config.maxProperties;
  }
  function syncPropertyDefaults(a, current, { purchaseCosts, events = [] }) {
    const purchases = new Map(events.filter(event => event.rollover).map(event => [event.propertyIndex, event]));
    for (const [index, property] of inputs.properties.entries()) {
      const prefix = 'property-' + index + '-';
      const when = purchaseMonth(inputs, index);
      $('future-properties').children[index].querySelector('summary').textContent =
        'Future home ' + (index + 1) + (when ? ' · ' + dateLabel(when) : '');
      $(prefix + 'month-hint').textContent = property.month ? 'Custom timing. Clear to link to the sale.'
        : when ? 'Linked to sale in ' + dateLabel(when) : 'Defaults to the preceding sale month.';
      const rate = purchaseRate(a, when, current);
      $(prefix + 'rate-hint').textContent = property.rate === '' && rate !== ''
        ? 'Default rate: ' + rateLabel.format(rate) + '%' : 'Clear to use the latest plan rate.';
      $(prefix + 'years-hint').textContent = property.years === '' && inputs.years !== ''
        ? 'Original term: ' + inputs.years + ' years' : 'Clear to use the original term.';
      $(prefix + 'carry-amount').textContent = cents(purchases.get(index)?.carried);
      for (const key of ['taxes', 'insurance']) {
        $(prefix + key + '-hint').textContent = property[key] === '' && purchaseCosts?.[index]
          ? 'Inflated default: ' + cents(purchaseCosts[index][key]) + '/yr' : 'Clear to use the previous cost plus inflation.';
      }
    }
  }
  $('add-property').addEventListener('click', () => {
    const index = inputs.properties.length;
    const properties = [...inputs.properties, config.property()];
    inputs = { ...inputs, properties };
    persist({ ...db, draft: inputs });
    renderPropertyInputs(index);
    $('property-' + index + '-month').focus();
    render();
  });
  for (const button of document.querySelectorAll('[data-apply-loan]')) {
    button.addEventListener('click', () => {
      const type = button.dataset.applyLoan;
      const message = $('apply-message');
      try {
        if (type !== 'original') {
          const result = calculatePlan(data.cleanInputs({ ...inputs, appliedLoan: type }));
          if (result.error) throw Error(result.error);
        }
        updateDraft({ ...inputs, appliedLoan: type });
        message.textContent = loanLabels[type] + ' is applied to the plan.';
      } catch (error) {
        message.textContent = error.message;
      }
      message.hidden = false;
    });
  }

  function selectView(next) {
    view = next;
    for (const button of document.querySelectorAll('[data-view]')) {
      const selected = next === button.dataset.view;
      $(button.dataset.view).hidden = !selected;
      if (selected) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    render();
  }
  for (const button of document.querySelectorAll('[data-view]')) button.addEventListener('click', () => selectView(button.dataset.view));
  for (const button of document.querySelectorAll('[data-open-view]')) {
    button.addEventListener('click', () => {
      selectView(button.dataset.openView);
      document.querySelector('.tabs').scrollIntoView();
    });
  }
  $('frequency').addEventListener('change', render);
  $('move-frequency').addEventListener('change', () => {
    moveChartActive = null;
    drawMoveCharts();
  });

  function metrics(id, entries) {
    $(id).replaceChildren(...entries.map(([title, value, detail]) => {
      const card = node('article', null, 'card metric');
      card.append(node('p', title), node('strong', value), node('small', detail));
      return card;
    }));
  }
  function definitionItems(entries) {
    return entries.map(([title, value]) => {
      const row = node('div');
      row.append(node('dt', title), node('dd', value));
      return row;
    });
  }
  function definitions(id, entries) {
    $(id).replaceChildren(...definitionItems(entries));
  }
  function table(id, heads, rows) {
    const wrap = node('div', null, 'table-scroll');
    wrap.tabIndex = 0;
    wrap.setAttribute('role', 'region');
    const labels = { 'mortgage-table': 'Amortization schedule', 'equity-table': 'Home equity schedule',
      'comparison-table': 'Loan scenario comparison', 'move-events': 'Property transactions', 'move-table': 'Annual property totals' };
    wrap.setAttribute('aria-label', labels[id]);
    const grid = node('table');
    const header = grid.createTHead().insertRow();
    for (const head of heads) {
      const th = node('th', head);
      th.scope = 'col';
      header.append(th);
    }
    const body = grid.createTBody();
    for (const values of rows) {
      const row = body.insertRow();
      const th = node('th', values[0]);
      th.scope = 'row';
      row.append(th);
      for (const value of values.slice(1)) row.insertCell().textContent = value;
    }
    wrap.append(grid);
    $(id).replaceChildren(wrap);
  }

  const series = [['value', '#2d4c60'], ['equity', '#07806e'], ['balance', '#bb6637']];
  function drawChart() {
    if (view !== 'overview' || !model?.rows) return;
    const points = model.annual;
    plotChart($('chart'), points, series, chartActive);
    const selected = chartActive === null ? null : points[Math.min(chartActive, points.length - 1)];
    $('chart-point').textContent = selected ? selected.year + ' · Value ' + money(selected.value) + ' · Equity ' + money(selected.equity) + ' · Balance ' + money(selected.balance)
      : 'Year-end values. Open Home equity for the full schedule.';
  }
  function plotChart(canvas, points, series, active, markers = [], markKey) {
    const ctx = canvas.getContext('2d');
    const { width, height } = canvas.getBoundingClientRect();
    if (width <= 80 || !points.length) return;
    const density = window.devicePixelRatio || 1;
    canvas.width = width * density;
    canvas.height = height * density;
    ctx.scale(density, density);
    const values = points.flatMap(row => series.map(([key]) => row[key]));
    let low = Math.min(0, ...values);
    let high = Math.max(1, ...values);
    const rough = (high - low) / 4;
    const power = 10 ** Math.floor(Math.log10(rough));
    const step = ([1, 2, 2.5, 5, 10].find(n => n * power >= rough) ?? 10) * power;
    low = Math.floor(low / step) * step;
    high = Math.ceil(high / step) * step;
    const left = 61, right = width - 18, top = 15, bottom = height - 32;
    const x = i => points.length === 1 ? (left + right) / 2 : left + i / (points.length - 1) * (right - left);
    const y = value => bottom - (value - low) / (high - low) * (bottom - top);
    ctx.font = '12px system-ui';
    ctx.fillStyle = '#4d6270';
    ctx.textAlign = 'right';
    const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
    for (let value = low; value <= high + step / 10; value += step) {
      ctx.strokeStyle = '#dfe8ea';
      ctx.beginPath(); ctx.moveTo(left, y(value)); ctx.lineTo(right, y(value)); ctx.stroke();
      ctx.fillText((value < 0 ? '−$' : '$') + compact.format(Math.abs(value)), left - 8, y(value) + 4);
    }
    const labelWidth = points[0].date ? 112 : 70;
    const intervals = Math.max(1, Math.min(points.length - 1, Math.floor((right - left) / labelWidth)));
    ctx.textAlign = 'center';
    for (const i of new Set(Array.from({ length: intervals + 1 }, (_, j) => Math.round(j * (points.length - 1) / intervals)))) {
      ctx.fillText(points[i].year ?? dateLabel(points[i].date), Math.min(right - 15, Math.max(left + 12, x(i))), bottom + 23);
    }
    for (const [key, color] of series) {
      ctx.beginPath();
      points.forEach((row, i) => i ? ctx.lineTo(x(i), y(row[key])) : ctx.moveTo(x(i), y(row[key])));
      if (key === 'equity' && points.length > 1) {
        ctx.lineTo(x(points.length - 1), y(0)); ctx.lineTo(x(0), y(0)); ctx.closePath();
        ctx.fillStyle = '#0a8c7217'; ctx.fill();
        ctx.beginPath();
        points.forEach((row, i) => i ? ctx.lineTo(x(i), y(row[key])) : ctx.moveTo(x(i), y(row[key])));
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.4;
      ctx.stroke();
      if (active !== null || points.length === 1) {
        const i = Math.min(active ?? 0, points.length - 1);
        ctx.beginPath(); ctx.arc(x(i), y(points[i][key]), 4, 0, 2 * Math.PI);
        ctx.fillStyle = color; ctx.fill();
      }
    }
    let lastLabelX = -Infinity;
    for (const [i, text] of markers) {
      const px = x(i);
      const py = y(points[i][markKey]);
      ctx.strokeStyle = '#617886';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(px, top + 14); ctx.lineTo(px, bottom); ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.arc(px, py, 4, 0, 2 * Math.PI);
      ctx.fillStyle = '#102c3a'; ctx.fill();
      const labelX = Math.min(right - 24, Math.max(left + 24, px));
      if (labelX - lastLabelX >= 64) {
        ctx.fillStyle = '#102c3a';
        ctx.fillText(text, labelX, top + 3);
        lastLabelX = labelX;
      }
    }
  }
  const movePeriod = () => moveModel?.[$('move-frequency').value];
  const portfolioSeries = [['balance', '#bb6637'], ['equity', '#2d4c60'], ['equityWithProceeds', '#07806e']];
  const paymentSeries = [['pi', '#2d4c60'], ['carrying', '#07806e']];
  function moveMarkers(points) {
    const periodKey = point => point.date ?? point.year;
    const indices = new Map(points.map((point, i) => [periodKey(point), i]));
    const events = new Map();
    for (const event of moveModel.events) {
      const key = points[0].date ? event.date : Number(event.date.slice(0, 4));
      const i = indices.get(key);
      if (i === undefined) continue;
      const actions = events.get(i) ?? new Set();
      actions.add(event.action);
      events.set(i, actions);
    }
    return [...events].map(([i, actions]) => [i, actions.size > 1 ? 'Sell + buy' : actions.has('Sale') ? 'Sell' : 'Buy']);
  }
  function drawMoveCharts() {
    const points = movePeriod();
    if (view !== 'move' || !points) return;
    const markers = moveMarkers(points);
    plotChart($('portfolio-chart'), points, portfolioSeries, moveChartActive, markers, 'equityWithProceeds');
    plotChart($('payment-chart'), points, paymentSeries, moveChartActive, markers, 'carrying');
    const selected = moveChartActive === null ? null : points[Math.min(moveChartActive, points.length - 1)];
    const label = selected ? selected.year ?? dateLabel(selected.date) : '';
    const events = selected && markers.find(([i]) => i === moveChartActive)?.[1];
    const eventLabel = events ? ' · ' + events : '';
    $('portfolio-point').textContent = selected ? label + eventLabel + ' · Home equity and available proceeds ' + money(selected.equityWithProceeds) +
      ' · Home equity ' + money(selected.equity) + ' · Mortgage debt ' + money(selected.balance)
      : 'Dashed markers show purchases and sales.';
    $('payment-point').textContent = selected ? label + eventLabel + ' · P&I ' + money(selected.pi) + ' · Total property payments ' + money(selected.carrying)
      : 'Total property payments include principal, interest, taxes, insurance and extra principal.';
  }
  for (const id of ['portfolio-chart', 'payment-chart']) {
    $(id).addEventListener('pointermove', event => {
      const period = movePeriod();
      if (!period) return;
      const width = $(id).getBoundingClientRect().width;
      moveChartActive = Math.round(Math.max(0, Math.min(1, (event.offsetX - 61) / (width - 79))) * (period.length - 1));
      drawMoveCharts();
    });
    $(id).addEventListener('pointerleave', () => { moveChartActive = null; drawMoveCharts(); });
    new ResizeObserver(drawMoveCharts).observe($(id).parentElement);
  }
  $('chart').addEventListener('pointermove', event => {
    if (!model?.annual) return;
    const width = $('chart').getBoundingClientRect().width;
    chartActive = Math.round(Math.max(0, Math.min(1, (event.offsetX - 61) / (width - 79))) * (model.annual.length - 1));
    drawChart();
  });
  $('chart').addEventListener('pointerleave', () => { chartActive = null; drawChart(); });
  new ResizeObserver(drawChart).observe($('chart-wrap'));

  function showIssues(id, messages) {
    $(id).replaceChildren(...messages.map(message => node('li', message)));
    $(id).hidden = !messages.length;
  }
  function renderComparison(a) {
    const rows = compareLoans(a);
    const entries = [
      ['Term (years)', row => termLabel(row.term)],
      ['Interest rate', row => rateLabel.format(row.rate) + '%'],
      ['Monthly P&I payment', row => cents(row.pi)],
      ['Projected interest', row => money(row.interest)],
      ['Interest savings vs. original', row => money(row.savings)],
      ['Refinance payback break-even', row => {
        if (row.type !== 'refi') return '—';
        if (!row.fees) return 'No fees';
        return row.breakEven ? row.breakEvenMonths + ' mo · ' + dateLabel(row.breakEven) : 'No break-even';
      }],
      ['Payoff year & month', row => row.payoff ? dateLabel(row.payoff) : 'Beyond 100 years'],
      ['Scenario starts', row => dateLabel(row.when)],
      ['Extra principal / month', row => row.extra ? cents(row.extra) : '—'],
      ['Refinance fees', row => row.type === 'refi' ? money(row.fees) : '—'],
      ['First mortgage payoff', row => row.type === 'refi' ? cents(row.previousBalance) : '—'],
      ['New refinance principal', row => row.type === 'refi' ? cents(row.principal) : '—']
    ];
    table('comparison-table', ['Loan metric', ...rows.map(row => row.label)],
      entries.map(([label, value]) => [label, ...rows.map(row => row.error ? '—' : value(row))]));
    showIssues('comparison-issues', rows.filter(row => row.error).map(row => row.label + '. ' + row.error));
  }
  function renderMove(a) {
    const current = calculatePlan(a);
    const price = current.rows?.at(-1)?.projectedSalePrice;
    $('sale-price-hint').textContent = price == null ? 'Set a sale month to see the projected price.'
      : 'Projected selling price: ' + cents(price);
    moveModel = planMove(a, current);
    syncPropertyDefaults(a, current, moveModel);
    const messages = moveModel.error ? [moveModel.error] : moveModel.issues ?? [];
    showIssues('move-issues', messages);
    $('move-results').hidden = !!messages.length;
    if (messages.length) return;
    const { annual, events, peakCash, availableEquity } = moveModel;
    const total = annual.reduce((sum, row) => sum + row.net, 0);
    metrics('move-metrics', [['Peak cash needed for closings', money(peakCash), 'Before regular property payments'],
      ['Unused sale proceeds', money(availableEquity), 'Available for another down payment'],
      ['Net property cash flow', money(total), 'Includes regular property payments']]);
    $('no-move-events').hidden = !!events.length;
    $('move-events').hidden = !events.length;
    if (events.length) table('move-events', ['Month', 'Property', 'Event', 'Cash in / out', 'Equity carried over', 'Cash kept', 'Mortgage at event', 'New rate', 'New term'],
      events.map(event => [dateLabel(event.date), event.label, event.action, money(event.cash), money(event.carried), money(event.kept), money(event.balance),
        event.rate == null ? '—' : rateLabel.format(event.rate) + '%', event.years == null ? '—' : event.years + ' yr']));
    renderRollover(events);
    table('move-table', ['Year', 'Cash inflows', 'Cash outflows', 'Net cash flow', 'Mortgage debt', 'Home equity', 'Equity + available proceeds', 'P&I', 'Property payments'],
      annual.map(row => [row.year, money(row.inflow), money(row.outflow + row.carrying), money(row.net), money(row.balance),
        money(row.equity), money(row.equityWithProceeds), money(row.pi), money(row.carrying)]));
    drawMoveCharts();
  }
  function renderRollover(events) {
    $('equity-rollover').hidden = !events.length;
    const container = $('rollover-details');
    const open = new Map(Array.from(container.children, row => [row.dataset.event, row.open]));
    container.replaceChildren(...events.map((event, index) => {
      const details = node('details', null, 'rollover-breakdown');
      details.dataset.event = event.label + ' ' + event.action;
      details.open = open.get(details.dataset.event) ?? index < 2;
      const amount = event.rollover ? cents(event.carried) + ' rolled over' : cents(event.cash) + ' net proceeds';
      details.append(node('summary', event.label + ' ' + event.action.toLowerCase() + ' · ' + dateLabel(event.date) + ' · ' + amount));
      const list = node('dl');
      const purchase = event.rollover;
      const entries = purchase ? [
        ['Sale proceeds available before purchase', cents(purchase.availableBefore)],
        ['Less cash kept from sale', cents(event.kept)],
        ['Rollover percentage', rateLabel.format(purchase.rolloverPercent) + '%'],
        ['Equity rolled over', cents(event.carried)],
        ['Unused proceeds after purchase', cents(purchase.availableAfter)],
        ['Additional cash down payment', cents(purchase.cashDown)],
        ['Total down payment', cents(purchase.totalDown)],
        ['Purchase price', cents(purchase.price)],
        ['New mortgage', cents(event.balance)]
      ] : [
        ['Projected sale price', cents(event.price)], ['Less mortgage payoff', cents(event.balance)],
        ['Less selling costs', cents(event.sellingCosts)], ['Net sale proceeds', cents(event.cash)]
      ];
      list.append(...definitionItems(entries));
      details.append(list);
      return details;
    }));
  }
  function render() {
    const label = 'Applied to the plan: ' + loanLabels[inputs.appliedLoan];
    for (const id of ['mortgage-applied', 'compare-applied', 'move-applied']) $(id).textContent = label;
    for (const button of document.querySelectorAll('[data-apply-loan]')) {
      button.setAttribute('aria-pressed', String(button.dataset.applyLoan === inputs.appliedLoan));
    }
    if (view === 'plans' || view === 'help') {
      $('calculation-error').hidden = true;
      if (view === 'plans') renderPlans();
      return;
    }
    try {
      const clean = data.cleanInputs(inputs);
      if (view === 'compare' || view === 'move') {
        $(view).hidden = false;
        $('calculation-error').hidden = true;
        if (view === 'compare') renderComparison(clean);
        else renderMove(clean);
        return;
      }
      model = calculatePlan(clean);
    }
    catch (error) {
      if (view === 'compare' || view === 'move') {
        $('calculation-error').hidden = true;
        if (view === 'compare') {
          $('comparison-table').replaceChildren();
          showIssues('comparison-issues', [error.message]);
        } else {
          $('move-results').hidden = true;
          showIssues('move-issues', [error.message]);
          $('sale-price-hint').textContent = 'Correct the inputs to see the projected price.';
          for (const amount of $('future-properties').querySelectorAll('.rollover-amount')) amount.textContent = '—';
        }
        return;
      }
      model = { error: error.message };
    }
    $(view === 'mortgage' ? 'mortgage-results' : view).hidden = !!model.error;
    $('calculation-error').hidden = !model.error;
    $('calculation-error').textContent = model.error ?? '';
    if (model.error) return;
    const first = model.rows[0];
    const last = model.rows[model.rows.length - 1];
    const payoff = model.payoff ? dateLabel(model.payoff) : 'Beyond projection';
    if (view === 'overview') {
      metrics('overview-metrics', [
        ['Monthly PITI', cents(first.piti), 'First payment month'],
        ['Projected equity', money(last.equity), dateLabel(last.date)],
        ['Mortgage payoff', payoff, 'Within the modeled ownership period']
      ]);
      definitions('snapshot', [['Starting loan amount', money(model.amount)], ['Principal & interest / month', cents(first.pi)],
        ['Taxes & insurance / month', cents(first.taxes + first.insurance)], ['Interest over projection', money(model.interest)],
        ['Projected home value', money(last.value)], ['Projected loan balance', money(last.balance)]]);
      drawChart();
    } else if (view === 'mortgage') {
      metrics('mortgage-metrics', [['Monthly P&I', cents(first.pi), 'First payment month'],
        ['Interest over projection', money(model.interest), 'Through ' + dateLabel(last.date)], ['Mortgage payoff', payoff, 'Includes extra principal']]);
      const monthly = $('frequency').value === 'monthly';
      const format = monthly ? cents : money;
      const rows = monthly ? model.rows : model.annual;
      const keys = ['opening', 'pi', 'principal', 'interest', 'additional', 'taxes', 'insurance', 'piti', 'fees', 'balance'];
      const labels = [monthly ? 'Month' : 'Year', 'Opening balance', 'P&I', 'Principal incl. extra', 'Interest', 'Extra principal', 'Tax', 'Insurance', 'PITI', 'Fees paid', 'Ending balance'];
      table('mortgage-table', labels, rows.map(row => [
        monthly ? dateLabel(row.date) : row.year, ...keys.map(key => format(row[key]))
      ]));
      $('change-result').hidden = !model.change;
      if (model.change) {
        const results = [['New monthly P&I', cents(model.change.scheduled)], ['Projected interest savings', money(model.savings)]];
        if (inputs.appliedLoan === 'refi') results.push(['First mortgage payoff', cents(model.change.previousBalance)],
          ['New loan principal', cents(model.change.principal)], ['Refinance fees', money(model.change.fees)],
          ['Fee break-even', model.breakEven ? dateLabel(model.breakEven) : 'Beyond projection']);
        definitions('change-metrics', results);
      }
    } else {
      metrics('equity-metrics', [['Projected equity', money(last.equity), dateLabel(last.date)],
        ['Projected home value', money(last.value), dateLabel(last.date)],
        ['Projected loan balance', money(last.balance), dateLabel(last.date)]]);
      const keys = ['value', 'balance', 'equity', 'equityIn', 'piti'];
      table('equity-table', ['Year', 'Home value', 'Loan balance', 'Equity', 'Down payment / adjustment', 'PITI'],
        model.annual.map(row => [row.year, ...keys.map(key => money(row[key]))]));
    }
  }

  function ask(title, explanation, button, action, name = false) {
    pendingAction = action;
    $('dialog-title').textContent = title;
    $('dialog-text').textContent = explanation;
    $('confirm').textContent = button;
    $('plan-name-label').hidden = !name;
    $('plan-name').required = name;
    $('plan-name').value = '';
    $('plan-name').setCustomValidity('');
    $('dialog').showModal();
    $(name ? 'plan-name' : 'cancel').focus();
  }
  $('dialog').setAttribute('aria-labelledby', 'dialog-title');
  $('cancel').addEventListener('click', () => $('dialog').close());
  $('plan-name').addEventListener('input', () => $('plan-name').setCustomValidity(''));
  $('dialog-form').addEventListener('submit', event => {
    event.preventDefault();
    const name = $('plan-name').value.trim();
    if ($('plan-name').required && !name) {
      $('plan-name').setCustomValidity('Enter a plan name.');
      $('plan-name').reportValidity();
      return;
    }
    $('dialog').close();
    pendingAction(name);
  });
  const clearInputs = () => ({ ...Object.fromEntries(Object.keys(config.example()).map(key => [key, ''])),
    appliedLoan: 'original', refiFinance: false, properties: [] });
  $('clear-draft').addEventListener('click', () => ask('Clear current inputs?', 'The draft will be emptied. You can reopen any saved plan.', 'Clear inputs', () => {
    notice('');
    updateDraft(clearInputs());
  }));
  $('clear-all').addEventListener('click', () => ask('Clear all local data?', 'This removes the current inputs and every saved plan from this browser.', 'Clear all data', () => {
    notice('');
    updateDraftAndDatabase({ ...data.blank(), draft: clearInputs() });
  }));
  function updateDraftAndDatabase(next) {
    inputs = next.draft ?? config.example();
    persist(next);
    syncForm();
    renderPropertyInputs();
    render();
  }
  $('example').addEventListener('click', () => {
    if (db.draft) ask('Load example inputs?', 'The example will replace your current draft.', 'Load example', () => updateDraft(config.example()));
    else updateDraft(config.example());
  });
  $('save-plan').addEventListener('click', () => {
    let clean;
    try { clean = data.cleanInputs(inputs); }
    catch (error) { return notice(error.message); }
    const result = calculatePlan(clean);
    if (result.error) return notice(result.error);
    ask('Save as a plan', 'Give this set of inputs a name you can recognize later.', 'Save plan', name => {
      const id = globalThis.crypto?.randomUUID?.() ?? Date.now() + '-' + Math.random().toString(16).slice(2);
      notice('');
      persist({ ...db, draft: inputs, plans: [{ id, name, updated: new Date().toISOString(), inputs: clean }, ...db.plans] });
      selectView('plans');
    }, true);
  });
  function renderPlans() {
    if (!db.plans.length) {
      $('plan-list').replaceChildren(node('p', 'No saved plans yet.'));
      return;
    }
    $('plan-list').replaceChildren(...db.plans.map(plan => {
      const row = node('div', null, 'plan-row');
      const title = node('div');
      title.append(node('strong', plan.name), node('small', 'Saved ' + new Date(plan.updated).toLocaleDateString()));
      const actions = node('div', null, 'actions');
      const open = node('button', 'Open');
      open.setAttribute('aria-label', 'Open ' + plan.name);
      open.addEventListener('click', () => ask('Open saved plan?', 'The saved plan will replace the current draft.', 'Open plan', () => {
        notice('');
        updateDraft({ ...plan.inputs });
        selectView('overview');
      }));
      const remove = node('button', 'Delete', 'danger');
      remove.setAttribute('aria-label', 'Delete ' + plan.name);
      remove.addEventListener('click', () => ask('Delete saved plan?', plan.name + ' will be removed from this browser.', 'Delete plan', () => {
        notice('');
        persist({ ...db, plans: db.plans.filter(saved => saved.id !== plan.id) });
        renderPlans();
      }));
      actions.append(open, remove);
      row.append(title, actions);
      return row;
    }));
  }
  $('export').addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' }));
    const link = node('a');
    link.href = url;
    link.download = 'home-planner-' + new Date().toISOString().slice(0, 10) + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  $('import').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', async event => {
    const [file] = event.target.files;
    event.target.value = '';
    if (!file) return;
    try {
      if (file.size > 10 * 1024 * 1024) throw Error('This backup exceeds the 10 MB import limit.');
      const next = data.decode(await file.text());
      ask('Import planner database?', 'This backup contains ' + next.plans.length + ' saved plan(s) and will replace your current local data.', 'Replace local data', () => {
        notice('');
        updateDraftAndDatabase(next);
      });
    } catch (error) { notice(error.message); }
  });
  window.addEventListener('storage', event => {
    if (event.key !== data.key && event.key !== null) return;
    try {
      db = data.load();
      inputs = db.draft ?? config.example();
      $('save-status').textContent = db.draft ? 'Saved on this device' : 'Example inputs';
      syncForm();
      renderPropertyInputs();
      render();
    } catch { notice('The updated browser data could not be loaded.'); }
  });
  $('release').textContent = 'Version ' + config.release;
  if (db.draft) $('save-status').textContent = 'Saved on this device';
  syncForm();
  renderPropertyInputs();
  selectView('overview');
})();
