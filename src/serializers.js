// Ce qui sort de l'API est décrit ici, champ par champ (liste blanche).
// Une colonne ajoutée demain en base ne sortira pas tant que personne ne l'ajoute ici.

export function toPublicUser(row) {
  return {
    id: row.id,
    firstName: row.first_name,
    lastName: row.last_name,
    city: row.city,
    createdAt: row.created_at,
  };
}

export function toOrderSummary(row) {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    userId: row.user_id,
    status: row.status,
    totalCents: row.total_cents,
    currency: 'EUR',
    createdAt: row.created_at,
  };
}

export function toOrder(row, items) {
  return {
    id: row.id,
    status: row.status,
    restaurant: { id: row.restaurant_id, name: row.restaurant_name },
    // Dans une commande, l'utilisateur se résume à son id et son prénom.
    user: { id: row.user_id, firstName: row.user_first_name },
    items: items.map((it) => ({
      dishId: it.dish_id,
      name: it.name,
      quantity: it.quantity,
      unitPriceCents: it.unit_price_cents,
    })),
    // Étape 7 : trois champs ajoutés. totalCents garde son sens : le prix final payé.
    subtotalCents: row.subtotal_cents ?? row.total_cents,
    discountCents: row.discount_cents ?? 0,
    promoCode: row.promo_code ?? null,
    totalCents: row.total_cents,
    currency: 'EUR',
    createdAt: row.created_at,
  };
}

export function toPayment(row) {
  return {
    id: row.id,
    orderId: row.order_id,
    amountCents: row.amount_cents,
    currency: row.currency,
    status: row.status,
    createdAt: row.created_at,
  };
}
