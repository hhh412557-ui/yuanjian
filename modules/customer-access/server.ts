import { defineServerModule } from "@yuanjian/backend/modules";
import { identifyCustomerDenial, recordCustomerDenial, recordCustomerUsage, recordUnboundUsage, resolveCustomerAccess } from "./backend.ts";
import { recommendDelivery } from "./delivery-recommendations.ts";
import { readAccessPolicy } from "./policy.ts";

export default defineServerModule({
  name: "customer-access",
  profileAccess: { selfIssue: true, resolve: resolveCustomerAccess, record: recordCustomerUsage,
    publicAccess: async () => { const policy = await readAccessPolicy(); return { anonymous: policy.mode === "open", staticCredentials: policy.mode === "open" }; },
    recordDenied: recordCustomerDenial, identifyDenied: identifyCustomerDenial, recordUnbound: recordUnboundUsage, recommendDelivery },
});
