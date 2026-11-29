(() => {
  const key = 'schnacker.home-planner';
  const format = 'SchnackerSoftwareSolutions.home-planner';
  const version = 1;
  const blank = () => ({ format, version, draft: null, plans: [] });
  const config = globalThis.PlannerConfig;
  const dateKeys = new Set(['start', 'sale', 'fastMonth', 'fastLumpMonth', 'modifyMonth', 'refiMonth']);
  const choices = { appliedLoan: ['original', 'fast', 'modify', 'refi'] };
  const maxTerm = globalThis.PlannerConfig.maxTerm;
  const bounds = {
    years: [1, maxTerm, true], horizon: [1, 60, true],
    down: [-1e9, 1e9], refiCash: [-1e9, 1e9], rate: [0, 100], sellingCost: [0, 100], carry: [0, 100],
    modifyRate: [0, 100], refiRate: [0, 100],
    modifyYears: [1, maxTerm, true], refiYears: [1, maxTerm, true]
  };
  for (const field of ['taxGrowth', 'insuranceGrowth', 'appreciation', 'fastGrowth']) bounds[field] = [-100, 100];
  const validDate = (value, checkBounds) => typeof value === 'string' &&
    (value === '' || (/^\d{4,}-(0[1-9]|1[0-2])$/.test(value) &&
      (!checkBounds || (value >= '1000-01' && value <= '9899-12' && value.length === 7))));
  function validNumber(value, field, checkBounds) {
    const [min, max, integer] = bounds[field] ?? [0, 1e9];
    return value === '' || (Number.isFinite(value) &&
      (!checkBounds || (value >= min && value <= max && (!integer || Number.isInteger(value)))));
  }
  function cleanProperties(properties, checkBounds) {
    if (!Array.isArray(properties) || properties.length > config.maxProperties) throw Error('Invalid list of future properties.');
    const defaults = config.property();
    return properties.map(property => {
      if (!property || typeof property !== 'object' || Array.isArray(property)) throw Error('Invalid future property.');
      return Object.fromEntries(Object.entries(defaults).map(([field, fallback]) => {
        const value = Object.hasOwn(property, field) ? property[field] : fallback;
        const valid = field === 'month' || field === 'sale' ? validDate(value, checkBounds)
          : validNumber(value, field === 'down' ? 'purchaseDown' : field, checkBounds);
        if (!valid) throw Error('A future property input is outside its supported range.');
        return [field, value];
      }));
    });
  }

  function cleanInputs(record, checkBounds = true) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) throw Error('The file contains invalid plan inputs.');
    record = migrateLoan(record);
    const result = {};
    for (const [field, fallback] of Object.entries(globalThis.PlannerConfig.example())) {
      const value = Object.hasOwn(record, field) ? record[field] : fallback;
      if (field === 'properties') result[field] = cleanProperties(value, checkBounds);
      else if (typeof fallback === 'boolean' && typeof value === 'boolean') result[field] = value;
      else if (choices[field]?.includes(value)) result[field] = value;
      else if (dateKeys.has(field) && validDate(value, checkBounds)) result[field] = value;
      else if (!dateKeys.has(field) && !choices[field] && typeof fallback !== 'boolean') {
        if (validNumber(value, field, checkBounds)) {
          result[field] = value;
        } else throw Error('An input is outside its supported range.');
      } else throw Error('The file contains an invalid date or option.');
    }
    // Older plans could shorten the horizon with an age range.
    const { age, endAge } = record;
    if (Number.isInteger(age) && Number.isInteger(endAge) && age >= 0 && endAge <= 130 && endAge > age &&
      validNumber(result.horizon, 'horizon', true) && endAge - age < (+result.horizon || 30)) {
      result.horizon = endAge - age;
    }
    return result;
  }

  function migrateLoan(record) {
    if (Object.hasOwn(record, 'appliedLoan')) return record;
    if (choices.appliedLoan.includes(record.moveLoan)) return { ...record, appliedLoan: record.moveLoan };
    if (record.change === 'modify') return { ...record, appliedLoan: 'modify', modifyMonth: record.changeDate ?? '',
      modifyRate: record.newRate ?? '', modifyYears: record.newYears ?? '', modifyPayment: record.newPayment ?? '' };
    if (record.change === 'refinance') return { ...record, appliedLoan: 'refi', refiMonth: record.changeDate ?? '',
      refiRate: record.newRate === '' || record.newRate == null ? record.rate ?? '' : record.newRate,
      refiYears: record.newYears ?? '', refiFees: (+record.origination || 0) + (+record.otherFees || 0),
      refiFinance: !!record.financeFees, refiCash: record.cash ?? '' };
    if (+record.extra > 0 || +record.lump > 0) return { ...record, appliedLoan: 'fast', fastExtra: (+record.extra || 0) / 12,
      fastGrowth: record.extraGrowth ?? '', fastLump: record.lump ?? '', fastLumpMonth: record.lumpDate ?? '' };
    return record;
  }

  function decode(raw) {
    let db;
    try { db = JSON.parse(raw); } catch { throw Error('Choose a valid planner JSON backup.'); }
    if (db?.format !== format || db.version !== version || !Array.isArray(db.plans)) {
      throw Error('This file uses an unsupported planner database format.');
    }
    const ids = new Set();
    const plans = db.plans.map(plan => {
      if (!plan || typeof plan.id !== 'string' || !plan.id || ids.has(plan.id) ||
        typeof plan.name !== 'string' || !plan.name.trim() || plan.name.length > 80 ||
        typeof plan.updated !== 'string' || !Number.isFinite(Date.parse(plan.updated))) {
        throw Error('The file contains an invalid or duplicate saved plan.');
      }
      ids.add(plan.id);
      return { id: plan.id, name: plan.name, updated: plan.updated, inputs: cleanInputs(plan.inputs) };
    });
    return { format, version, draft: db.draft === null ? null : cleanInputs(db.draft, false), plans };
  }
  const load = () => {
    const raw = localStorage.getItem(key);
    return raw ? decode(raw) : blank();
  };
  const save = db => localStorage.setItem(key, JSON.stringify(db));
  globalThis.PlannerData = { blank, bounds, cleanInputs, decode, load, save, key };
})();
