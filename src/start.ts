import { createCsrfMiddleware, createStart } from "@tanstack/react-start";

// Start adds this check by itself only when there is no src/start.ts.
const csrf = createCsrfMiddleware({ filter: ({ handlerType }) => handlerType === "serverFn" });

export const startInstance = createStart(() => ({ requestMiddleware: [csrf] }));
