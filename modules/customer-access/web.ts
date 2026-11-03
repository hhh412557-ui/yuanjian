const customerAccess = {
  name: "customer-access",
  admin: { groups: [{ group: "客户管理", items: [{ to: "/admin/customers", label: "客户授权" }, { to: "/admin/customer-monitoring", label: "客户监控" }] }] },
};

export default customerAccess;
