/**
 * Bind the execution Durable Object stub on first use. Capability discovery
 * can still see that an execution namespace exists. Laboratory, browser and
 * terminal methods run only when a caller actually invokes them.
 */
export function createLazyExecutionAgent(namespace, namespaceId) {
  if (!namespace || typeof namespace.getByName !== 'function') return null;
  if (typeof namespaceId !== 'string' || !/^exec-[a-f0-9]{64}$/.test(namespaceId)) return null;
  let stub = null;
  let binds = 0;
  const bind = () => {
    if (!stub) {
      stub = namespace.getByName(namespaceId);
      binds += 1;
    }
    return stub;
  };
  return new Proxy(Object.create(null), {
    get(_target, property) {
      if (property === 'then') return undefined;
      if (property === '__lazyExecution') {
        return Object.freeze({ bound: stub != null, binds });
      }
      const agent = bind();
      const value = agent?.[property];
      return typeof value === 'function' ? value.bind(agent) : value;
    },
    has(_target, property) {
      return property in bind();
    }
  });
}
