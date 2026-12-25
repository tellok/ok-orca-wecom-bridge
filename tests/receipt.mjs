export function accepted(orcaSessionId, operationId) {
  return {
    status: 'accepted',
    receipt: { orcaSessionId, requestId: 'request-' + operationId, chat: { sessionId: orcaSessionId, operationId } },
  };
}
