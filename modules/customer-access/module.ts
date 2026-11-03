import { defineModule } from "@yuanjian/contracts/modules";

export default defineModule({
  name: "customer-access",
  adminPages: [{ path: "admin/customers", file: "web/customers.tsx" }, { path: "admin/customer-monitoring", file: "web/monitoring.tsx" }],
  apiPaths: [/^\/api\/admin\/customer-access(?:\/|$)/],
});
