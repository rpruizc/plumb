import { readFileSync } from "node:fs";

export interface User {
	id: string;
	name: string;
	email: string;
}

export async function fetchUser(id: string): Promise<User> {
	const response = await fetch(`https://api.example.com/v2/users/${id}`);
	if (!response.ok) throw new Error("UserNotFound");
	return response.json() as Promise<User>;
}

export function loadConfig(path: string): Record<string, unknown> {
	const raw = readFileSync(path, "utf-8");
	return JSON.parse(raw) as Record<string, unknown>;
}
