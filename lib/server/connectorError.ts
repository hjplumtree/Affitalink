class ConnectorError extends Error {
  type: string;
  extra: { status?: number; cause?: string; persistenceError?: string };

  constructor(type: string, message: string, extra: ConnectorError["extra"] = {}) {
    super(message);
    this.name = "ConnectorError";
    this.type = type;
    this.extra = extra;
  }
}

export { ConnectorError };
