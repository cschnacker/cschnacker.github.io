/* Annual maintenance lives here. Release changes never overwrite saved inputs. */
globalThis.PlannerConfig = {
  release: '2026.10',
  currency: 'USD',
  maxTerm: 50,
  maxProperties: 20,
  property() {
    return { month: '', price: '', down: '', carry: 100, cashOut: '', rate: '', years: '', fees: '', taxes: '', insurance: '',
      appreciation: '', sale: '', sellingCost: '' };
  },
  example() {
    const year = new Date().getFullYear();
    return {
      price: 450000, down: 90000, start: year + '-01', years: 30, rate: 6.25,
      taxes: 4800, insurance: 1800, taxGrowth: 2, insuranceGrowth: 3, appreciation: 3,
      sale: '', salePrice: '', sellingCost: 0, horizon: 30, appliedLoan: 'original',
      fastMonth: '', fastExtra: '', fastGrowth: '', fastLump: '', fastLumpMonth: '',
      modifyMonth: '', modifyRate: '', modifyYears: '', modifyPayment: '',
      refiMonth: '', refiRate: '', refiYears: '', refiFees: '', refiFinance: false, refiCash: '',
      properties: []
    };
  }
};
