import { utilsPlugin } from "./plugin.ts";

export const messages = utilsPlugin.messages({
	en: {
		limit: (from: string, to: string) => `${from} reached its limit, so this session now uses ${to}.`,
		failed: (from: string, to: string) => `${from} can't answer right now, so this session now uses ${to}.`,
	},
	vi: {
		limit: (from: string, to: string) => `${from} đã hết hạn mức, nên phiên này chuyển sang dùng ${to}.`,
		failed: (from: string, to: string) => `${from} hiện không trả lời được, nên phiên này chuyển sang dùng ${to}.`,
	},
});
