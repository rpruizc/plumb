export interface Item {
	name: string;
	price: number;
	quantity: number;
}

export function computeTotal(items: Item[]): number {
	if (items.length === 0) {
		throw new Error("EmptyCartError");
	}
	return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

export function applyDiscount(total: number, discountPercent: number): number {
	const clamped = Math.max(0, Math.min(100, discountPercent));
	return total * (1 - clamped / 100);
}

export function formatPrice(amount: number): string {
	return `$${amount.toFixed(2)}`;
}
