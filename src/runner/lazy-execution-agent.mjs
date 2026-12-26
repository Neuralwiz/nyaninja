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
      if (typeof value !== 'function') return value;
      // workerd Durable Object RPC stubs expose `.bind` as a remote method, not
      // Function.prototype.bind. Invoking it throws: The RPC receiver does not
      // implement the method "bind".
      return (...args) => Reflect.apply(value, agent, args);
    },
    has(_target, property) {
      return property in bind();
    }
  });
}
