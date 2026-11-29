(() => {
  const oneMonth = /^\d{4}-(0[1-9]|1[0-2])$/;
  const month = value => oneMonth.test(value) ? Number(value.slice(0, 4)) * 12 + Number(value.slice(5)) - 1 : NaN;
  const date = value => Math.floor(value / 12) + '-' + String(value % 12 + 1).padStart(2, '0');
  const payment = (balance, apr, months) => {
    const rate = apr / 1200;
    return rate ? balance * rate / -Math.expm1(-months * Math.log1p(rate)) : balance / months;
  };
  const optional = (a, key, fallback) => a[key] === '' ? fallback : Number(a[key]);

  function projectionEnd(a, start) {
    return start + (+a.horizon || 30) * 12 - 1;
  }

  function refinanceBreakEven(change, original, refinance) {
    const firstMonth = change.at - original.rows[0].at;
    let savings = 0;
    const months = Math.max(original.rows.length, refinance.rows.length);
    for (let i = firstMonth; i < months; i++) {
      savings += (original.rows[i]?.interest ?? 0) - (refinance.rows[i]?.interest ?? 0);
      if (savings >= change.fees - 1e-7) return change.at + i - firstMonth;
    }
    return null;
  }

  function calculate(a, { lastMonth, summarizeChange = true, stopAtPayoff = false } = {}) {
    const issue = message => ({ error: message });
    const [start, sale, changeAt, lumpAt] = [a.start, a.sale, a.changeDate, a.lumpDate].map(month);
    const enabled = a.change !== 'none';
    const refinancing = a.change === 'refinance';
    const needsDate = [[a.sale, sale], [a.lumpDate, lumpAt], ...(enabled ? [[a.changeDate, changeAt]] : [])];
    if (!Number.isFinite(start) || a.price === '' || Number(a.price) <= 0 || a.rate === '' || !Number(a.years)) {
      return issue('Enter a home value, loan start month, interest rate and term to see projections.');
    }
    if (needsDate.some(([raw, parsed]) => raw && (!Number.isFinite(parsed) || parsed < start))) {
      return issue('Check that each event month is on or after the loan start.');
    }
    if (+a.down > +a.price) return issue('Down payment or starting equity cannot exceed the home value.');
    if (enabled && (!Number.isFinite(changeAt) || (a.sale && changeAt > sale))) {
      return issue('Enter a loan change month within the ownership period.');
    }
    const end = Math.min(lastMonth ?? projectionEnd(a, start), Number.isFinite(sale) ? sale : Infinity);
    if (enabled && changeAt > end) return issue('The loan change month must fall within the projection.');
    const extraAt = a.extraStart ? month(a.extraStart) : start;

    const amount = +a.price - +a.down;
    let balance = amount;
    let value = +a.price;
    let { rate, taxes, insurance, taxGrowth, insuranceGrowth, appreciation, extra, extraGrowth } = a;
    let scheduled = payment(balance, +rate, +a.years * 12);
    let maturity = start + +a.years * 12;
    let payoff = balance === 0 ? start : null;
    let change = null;
    const rows = [];
    for (let at = start; at <= end; at++) {
      const i = at - start;
      if (i && i % 12 === 0) {
        value *= 1 + appreciation / 100;
        taxes *= 1 + taxGrowth / 100;
        insurance *= 1 + insuranceGrowth / 100;
        if (at > extraAt) extra *= 1 + extraGrowth / 100;
      }
      let fees = 0;
      if (enabled && at === changeAt) {
        if (balance <= 0) return issue('Choose a loan change month before the mortgage is paid off.');
        fees = refinancing ? +a.origination + +a.otherFees : 0;
        const previousBalance = balance;
        if (refinancing) {
          balance = previousBalance - a.cash + (a.financeFees ? fees : 0);
          if (balance < 0) return issue('Refinance paydown cannot exceed the payoff plus any financed fees.');
        }
        rate = optional(a, 'newRate', rate);
        maturity = at + optional(a, 'newYears', Math.max(1, maturity - at) / 12) * 12;
        scheduled = refinancing ? payment(balance, rate, maturity - at)
          : optional(a, 'newPayment', payment(balance, rate, maturity - at));
        if (balance > 0 && scheduled <= balance * rate / 1200) {
          return issue('The modified principal and interest payment must exceed first-month interest.');
        }
        taxes = optional(a, 'newTaxes', taxes);
        insurance = optional(a, 'newInsurance', insurance);
        taxGrowth = optional(a, 'newTaxGrowth', taxGrowth);
        insuranceGrowth = optional(a, 'newInsuranceGrowth', insuranceGrowth);
        extra = optional(a, 'newExtra', extra);
        extraGrowth = optional(a, 'newExtraGrowth', extraGrowth);
        value = optional(a, 'newValue', value);
        appreciation = optional(a, 'newAppreciation', appreciation);
        change = { at, fees, scheduled, previousBalance, principal: balance, rate, term: Math.round(maturity - at) };
        if (balance === 0) payoff = at;
      }
      const opening = balance;
      const interest = opening * rate / 1200;
      const pi = Math.min(scheduled, opening + interest);
      let principal = Math.max(0, pi - interest);
      const additional = Math.min(Math.max(0, opening - principal),
        (at >= extraAt ? +extra / 12 : 0) + ((a.lumpDate ? at === lumpAt : !i) ? +a.lump : 0));
      principal += additional;
      balance = Math.max(0, opening - principal);
      if (balance < 1e-7) {
        balance = 0;
        if (opening > 0) payoff = at;
      }
      const projectedSalePrice = at === sale ? value : null;
      const homeValue = at === sale ? optional(a, 'salePrice', value) : value;
      const equity = homeValue - balance;
      rows.push({ at, date: date(at), opening, balance, value: homeValue, equity, pi, principal, interest, additional,
        taxes: taxes / 12, insurance: insurance / 12, piti: pi + taxes / 12 + insurance / 12,
        fees: a.financeFees ? 0 : fees, equityIn: (!i ? +a.down : 0) + (refinancing && at === changeAt ? +a.cash : 0),
        projectedSalePrice, proceeds: at === sale ? equity - homeValue * a.sellingCost / 100 : null });
      if (stopAtPayoff && payoff !== null && (!enabled || change)) break;
    }
    const annual = [];
    const additive = ['pi', 'principal', 'interest', 'additional', 'taxes', 'insurance', 'piti', 'fees', 'equityIn'];
    for (const row of rows) {
      const year = Number(row.date.slice(0, 4));
      let total = annual[annual.length - 1];
      if (!total || total.year !== year) {
        total = { year, opening: row.opening };
        for (const key of additive) total[key] = 0;
        annual.push(total);
      }
      for (const key of additive) total[key] += row[key];
      Object.assign(total, { balance: row.balance, value: row.value, equity: row.equity, proceeds: row.proceeds });
    }
    const interest = rows.reduce((sum, row) => sum + row.interest, 0);
    let savings = null;
    let breakEven = null;
    if (change && summarizeChange) {
      const base = calculate({ ...a, change: 'none' }, { lastMonth, summarizeChange: false });
      savings = base.interest - interest;
      if (refinancing) {
        const reached = refinanceBreakEven(change, base, { rows });
        if (reached !== null) breakEven = date(reached);
      }
    }
    return { amount, rows, annual, interest, payoff: payoff === null ? null : date(payoff), change, savings, breakEven };
  }
  const scenarios = [
    ['original', 'Original loan'], ['fast', 'Faster payoff'],
    ['modify', 'No-cost modification'], ['refi', 'Refinance']
  ];

  function scenarioInputs(a, type) {
    const baseline = { ...a, change: 'none', changeDate: '', extra: 0, extraGrowth: 0, lump: 0, lumpDate: '' };
    if (type === 'original') return { inputs: baseline };
    if (type === 'fast') {
      if (!a.fastExtra && !a.fastLump) return { error: 'Enter an extra monthly or one-time principal payment.' };
      const extraStart = a.fastMonth || a.start;
      const lumpDate = a.fastLumpMonth || extraStart;
      const dates = [a.fastExtra ? extraStart : '', a.fastLump ? lumpDate : ''].filter(Boolean).sort();
      if (dates.some(value => month(value) < month(a.start) || month(value) >= month(a.start) + a.years * 12)) {
        return { error: 'Start extra payments during the original loan term.' };
      }
      return { inputs: { ...baseline, extraStart, extra: a.fastExtra * 12, extraGrowth: +a.fastGrowth,
        lump: +a.fastLump, lumpDate: a.fastLump ? lumpDate : '' }, when: dates[0] };
    }
    const refi = type === 'refi';
    const when = refi ? a.refiMonth : a.modifyMonth;
    if (!when) return { error: 'Enter the first payment month under the new terms.' };
    if (refi && a.refiRate === '') return { error: 'Enter the refinance interest rate.' };
    if (!refi && [a.modifyRate, a.modifyYears, a.modifyPayment].every(value => value === '')) {
      return { error: 'Enter a revised rate, remaining term or monthly P&I payment.' };
    }
    return {
      when,
      inputs: { ...baseline, change: refi ? 'refinance' : 'modify', changeDate: when,
        newRate: refi ? a.refiRate : a.modifyRate, newYears: refi ? a.refiYears : a.modifyYears,
        newPayment: refi ? '' : a.modifyPayment, cash: refi ? +a.refiCash : 0,
        origination: refi ? +a.refiFees : 0, otherFees: 0, financeFees: refi && a.refiFinance,
        newTaxes: '', newInsurance: '', newTaxGrowth: '', newInsuranceGrowth: '',
        newValue: '', newAppreciation: '', newExtra: '', newExtraGrowth: '' }
    };
  }

  function calculatePlan(a) {
    const selected = scenarioInputs(a, a.appliedLoan);
    if (selected.error) return selected;
    if (selected.when && a.sale && month(selected.when) > month(a.sale)) {
      return { error: 'The applied loan change starts after the current home sale.' };
    }
    if (selected.when && month(selected.when) > projectionEnd(a, month(a.start))) {
      return { error: 'The applied loan change starts after the planning horizon.' };
    }
    return calculate(selected.inputs);
  }

  function compareLoans(a) {
    const lastMonth = month(a.start) + 100 * 12 - 1;
    const options = { lastMonth, summarizeChange: false, stopAtPayoff: true };
    const original = calculate({ ...scenarioInputs(a, 'original').inputs, sale: '' }, options);
    return scenarios.map(([type, label]) => {
      if (original.error) return { type, label, error: original.error };
      const selected = scenarioInputs(a, type);
      if (selected.error) return { type, label, error: selected.error };
      const loan = type === 'original' ? original : calculate({ ...selected.inputs, sale: '' }, options);
      if (loan.error) return { type, label, error: loan.error };
      const reached = type === 'refi' && loan.change.fees ? refinanceBreakEven(loan.change, original, loan) : null;
      return { type, label, when: selected.when || a.start, pi: loan.change?.scheduled ?? loan.rows[0].pi,
        term: loan.change?.term ?? a.years * 12, rate: loan.change?.rate ?? +a.rate,
        extra: type === 'fast' ? +a.fastExtra : 0, fees: loan.change?.fees ?? 0,
        previousBalance: loan.change?.previousBalance, principal: loan.change?.principal,
        interest: loan.interest, savings: original.interest - loan.interest, payoff: loan.payoff,
        breakEven: reached === null ? null : date(reached),
        breakEvenMonths: reached === null ? null : reached - loan.change.at + 1 };
    });
  }

  function purchaseMonth(a, index) {
    return a.properties[index].month || (index === 0 ? a.sale : a.properties[index - 1].sale);
  }

  function purchaseRate(a, at, current) {
    return current.change && at >= date(current.change.at) ? current.change.rate : a.rate;
  }

  function planMove(a, current = calculatePlan(a)) {
    if (current.error) return current;
    const start = month(a.start);
    const end = projectionEnd(a, start);
    if (a.sale && month(a.sale) > end) return { error: 'Extend the projection to include the current home sale.' };
    const config = globalThis.PlannerConfig;
    const homes = [{ label: 'Current home', loan: current, cash: 0, carried: 0 }];
    const issues = [];
    const schedule = a.sale ? [{ at: month(a.sale), sale: true, index: 0 }] : [];
    for (const [i, property] of a.properties.entries()) {
      const label = 'Future home ' + (i + 1);
      const buyAt = month(purchaseMonth(a, i));
      const sellAt = month(property.sale);
      let error;
      if (!Number.isFinite(buyAt)) {
        error = 'Enter a purchase month or schedule the preceding home sale.';
      } else if (!(+property.price > 0)) {
        error = 'Enter the purchase price.';
      } else if (buyAt < start || buyAt > end) {
        error = 'Choose a purchase month within the planning horizon.';
      } else if (property.sale && (sellAt <= buyAt || sellAt > end)) {
        error = 'Choose a sale month after purchase and within the planning horizon.';
      } else if (+property.down > +property.price) {
        error = 'Down payment cannot exceed the purchase price.';
      }
      if (error) {
        issues.push(label + '. ' + error);
        continue;
      }
      schedule.push({ at: buyAt, sale: false, index: i + 1 });
      if (property.sale) schedule.push({ at: sellAt, sale: true, index: i + 1 });
    }
    if (issues.length) return { issues };
    schedule.sort((a, b) => a.at - b.at || Number(b.sale) - Number(a.sale) || a.index - b.index);
    let availableEquity = 0;
    const equityByMonth = new Map();
    const purchaseCosts = [];
    let lastPurchase = { at: start, taxes: +a.taxes, insurance: +a.insurance };
    for (const event of schedule) {
      if (event.sale) {
        availableEquity += Math.max(0, homes[event.index].loan.rows.at(-1).proceeds);
        equityByMonth.set(event.at, availableEquity);
        continue;
      }
      const property = a.properties[event.index - 1];
      const availableBefore = availableEquity;
      const rolloverPercent = optional(property, 'carry', 100);
      const cashDown = +property.down;
      const kept = Math.min(+property.cashOut || 0, availableBefore);
      const carried = Math.min((availableBefore - kept) * (rolloverPercent / 100), +property.price - cashDown);
      availableEquity -= carried + kept;
      equityByMonth.set(event.at, availableEquity);
      const yearsSincePurchase = Math.floor((event.at - lastPurchase.at) / 12);
      const taxes = lastPurchase.taxes * (1 + a.taxGrowth / 100) ** yearsSincePurchase;
      const insurance = lastPurchase.insurance * (1 + a.insuranceGrowth / 100) ** yearsSincePurchase;
      purchaseCosts[event.index - 1] = { taxes, insurance };
      const next = { ...config.example(), start: date(event.at), sale: property.sale,
        sellingCost: +property.sellingCost, price: property.price, down: cashDown + carried,
        rate: optional(property, 'rate', purchaseRate(a, date(event.at), current)),
        years: optional(property, 'years', a.years), taxes: optional(property, 'taxes', taxes),
        insurance: optional(property, 'insurance', insurance), taxGrowth: +a.taxGrowth,
        insuranceGrowth: +a.insuranceGrowth, appreciation: +property.appreciation };
      lastPurchase = { at: event.at, taxes: next.taxes, insurance: next.insurance };
      const loan = calculate(scenarioInputs(next, 'original').inputs, { lastMonth: end, summarizeChange: false });
      homes[event.index] = { label: 'Future home ' + event.index, loan, cash: next.down + +property.fees,
        carried, kept, rate: next.rate, years: next.years,
        rollover: { availableBefore, availableAfter: availableEquity, rolloverPercent, cashDown,
          totalDown: next.down, price: +property.price } };
    }

    const through = Math.max(...homes.map(({ loan }) => loan.rows.at(-1).at));
    const months = Array.from({ length: through - start + 1 }, (_, i) => ({
      at: start + i, date: date(start + i), inflow: 0, outflow: 0, carrying: 0, pi: 0, equity: 0, balance: 0,
      saleCash: 0, purchaseCash: 0
    }));
    const events = [];
    for (const [i, { label, loan, cash, carried, kept, rate, years, rollover }] of homes.entries()) {
      for (const [j, row] of loan.rows.entries()) {
        const entry = months[row.at - start];
        entry.carrying += row.piti + row.additional;
        entry.pi += row.pi;
        const adjustment = i === 0 ? row.equityIn - (j === 0 ? +a.down : 0) : 0;
        entry.outflow += row.fees + Math.max(0, adjustment) + (i && j === 0 ? cash : 0);
        entry.inflow += Math.max(0, -adjustment);
        if (i && j === 0) {
          entry.purchaseCash += cash;
          events.push({ at: row.at, date: row.date, label, action: 'Purchase', cash: -cash,
            propertyIndex: i - 1, carried, kept, balance: loan.amount, rate, years, rollover });
        }
        if (row.proceeds === null) {
          entry.balance += row.balance;
          entry.equity += row.equity;
        } else {
          entry.saleCash += row.proceeds;
          entry.inflow += Math.max(0, row.proceeds);
          entry.outflow += Math.max(0, -row.proceeds);
          events.push({ at: row.at, date: row.date, label, action: 'Sale', cash: row.proceeds,
            balance: row.balance, price: row.value, sellingCosts: row.equity - row.proceeds });
        }
      }
    }
    const totals = new Map();
    let closingCash = 0;
    let peakCash = 0;
    let saleEquity = 0;
    for (const item of months) {
      saleEquity = equityByMonth.get(item.at) ?? saleEquity;
      item.equityWithProceeds = item.equity + saleEquity;
      closingCash += item.inflow - item.outflow;
      peakCash = Math.max(peakCash, -closingCash);
      item.net = item.inflow - item.outflow - item.carrying;
      const year = Number(item.date.slice(0, 4));
      const entry = totals.get(year) ?? { year, inflow: 0, outflow: 0, net: 0, carrying: 0, pi: 0, saleCash: 0, purchaseCash: 0 };
      for (const key of ['inflow', 'outflow', 'carrying', 'pi', 'saleCash', 'purchaseCash']) entry[key] += item[key];
      entry.balance = item.balance;
      entry.equity = item.equity;
      entry.equityWithProceeds = item.equityWithProceeds;
      entry.net = entry.inflow - entry.outflow - entry.carrying;
      totals.set(year, entry);
    }
    events.sort((a, b) => a.at - b.at || (a.action === 'Sale' ? -1 : 1) - (b.action === 'Sale' ? -1 : 1));
    return { annual: [...totals.values()], months, events, peakCash, closingCash, availableEquity, purchaseCosts };
  }
  globalThis.PlannerCalculations = { calculatePlan, payment, compareLoans, planMove, purchaseMonth, purchaseRate, scenarios };
})();
