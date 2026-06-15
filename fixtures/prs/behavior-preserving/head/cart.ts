export interface Item {
	name: string;
	price: number;
	quantity: number;
}

export function computeTotal(items: Item[]): number {
	if (items.length === 0) {
		throw new Error("EmptyCartError");
	}
	return items.reduce((accumulator, currentItem) => accumulator + lineTotal(currentItem), 0);
}

function lineTotal(item: Item): number {
	return item.price * item.quantity;
}

export function applyDiscount(total: number, discountPercent: number): number {
	if (discountPercent < 0 || discountPercent > 100) {
		throw new Error("InvalidDiscountError");
	}
	return total * (1 - discountPercent / 100);
}

export function formatPrice(amount: number): string {
	return `$${amount.toFixed(2)}`;
}
