import "express";

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      user?: { id: string; email: string; name: string; role: "customer" | "admin"; emailVerified: boolean };
      sessionId?: string;
      sessionCreatedAt?: Date;
    }
  }
}
export {};
