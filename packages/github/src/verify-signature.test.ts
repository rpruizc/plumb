import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyWebhookSignature } from "./verify-signature.js";

const SECRET = "test-secret-123";

function sign(payload: string, secret: string): string {
	return `sha256=${createHmac("sha256", secret).update(payload).digest("hex")}`;
}

describe("verifyWebhookSignature", () => {
	it("returns true for a valid signature", () => {
		const payload = JSON.stringify({ action: "opened" });
		const sig = sign(payload, SECRET);
		expect(verifyWebhookSignature(payload, sig, SECRET)).toBe(true);
	});

	it("returns false for an invalid signature", () => {
		const payload = JSON.stringify({ action: "opened" });
		const sig = sign(payload, "wrong-secret");
		expect(verifyWebhookSignature(payload, sig, SECRET)).toBe(false);
	});

	it("returns false when signature is undefined", () => {
		const payload = JSON.stringify({ action: "opened" });
		expect(verifyWebhookSignature(payload, undefined, SECRET)).toBe(false);
	});

	it("returns false for a tampered payload", () => {
		const payload = JSON.stringify({ action: "opened" });
		const sig = sign(payload, SECRET);
		const tampered = JSON.stringify({ action: "closed" });
		expect(verifyWebhookSignature(tampered, sig, SECRET)).toBe(false);
	});

	it("handles Buffer payloads", () => {
		const payload = Buffer.from(JSON.stringify({ action: "opened" }));
		const sig = sign(payload.toString(), SECRET);
		expect(verifyWebhookSignature(payload, sig, SECRET)).toBe(true);
	});
});
