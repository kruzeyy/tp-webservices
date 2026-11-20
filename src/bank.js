// Banque simulée. Dans un vrai projet : appel au prestataire de paiement (Stripe, Adyen…)
// en lui transmettant la même clé d'idempotence, pour qu'il ne débite pas deux fois non plus.

export const bank = {
  debitCount: 0,
  debit(amountCents) {
    if (!Number.isInteger(amountCents) || amountCents <= 0) throw new Error('Montant invalide');
    this.debitCount += 1;
    return { ok: true };
  },
};
