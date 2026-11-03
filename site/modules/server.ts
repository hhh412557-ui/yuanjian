// The backend of the site's modules, installed by the api and the worker when they start (site/modules/index.ts).
import type { ServerModule } from "@yuanjian/backend/modules";
import customerAccess from "@yuanjian/customer-access/server";

export const SERVER_MODULES: readonly ServerModule[] = [customerAccess];
