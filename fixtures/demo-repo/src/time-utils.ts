export function getGreeting(): string {
	const hour = new Date().getHours();
	if (hour < 12) return "Good morning";
	if (hour < 18) return "Good afternoon";
	return "Good evening";
}

export function generateId(): string {
	return `id-${Math.random().toString(36).slice(2, 10)}`;
}
