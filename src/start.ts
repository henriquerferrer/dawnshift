import { createStart } from "@tanstack/react-start";
import {
  requireDevice,
  requireDeviceInProcess,
  requireOwnOrigin,
  requireSameSite,
} from "./app/auth/middleware.ts";

export const startInstance = createStart(() => ({
  requestMiddleware: [requireOwnOrigin, requireSameSite, requireDevice],
  functionMiddleware: [requireDeviceInProcess],
}));
