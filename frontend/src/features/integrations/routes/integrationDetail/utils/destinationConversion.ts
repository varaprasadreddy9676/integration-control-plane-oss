/** Move the current single delivery into the first destination without changing
 * the delivery's own settings. The server still receives the historical shape. */
export const singleToDestinations = (values: Record<string, any>) => {
  const {
    targetUrl,
    httpMethod,
    transformation,
    transformationMode,
    stages,
    send,
    outgoingAuthType,
    outgoingAuthConfig,
    ...integration
  } = values;
  const transformationValue = transformation || { mode: transformationMode || 'NONE', script: '' };
  return {
    ...integration,
    targetUrl: undefined,
    transformation: undefined,
    stages: undefined,
    send: undefined,
    actions: [{
      kind: 'HTTP',
      name: values.name ? `${values.name} destination` : 'Destination 1',
      targetUrl: targetUrl || '',
      httpMethod: httpMethod || 'POST',
      outgoingAuthType,
      outgoingAuthConfig,
      transformationMode: transformationValue.mode || transformationMode || 'SCRIPT',
      transformation: transformationValue,
      stages: stages || [],
      send,
    }],
  };
};

/** Move the first destination back onto the integration. Extra destinations
 * are intentionally discarded only after the caller has confirmed. */
export const destinationToSingle = (values: Record<string, any>) => {
  const first = values.actions?.[0] || {};
  const {
    actions: _actions,
    targetUrl: _targetUrl,
    httpMethod: _httpMethod,
    transformation: _transformation,
    transformationMode: _transformationMode,
    stages: _stages,
    send: _send,
    outgoingAuthType: _outgoingAuthType,
    outgoingAuthConfig: _outgoingAuthConfig,
    ...integration
  } = values;
  return {
    ...integration,
    targetUrl: first.targetUrl || '',
    httpMethod: first.httpMethod || 'POST',
    outgoingAuthType: first.outgoingAuthType,
    outgoingAuthConfig: first.outgoingAuthConfig,
    transformationMode: first.transformationMode || first.transformation?.mode || 'SCRIPT',
    transformation: first.transformation,
    stages: first.stages || [],
    send: first.send,
    actions: [],
  };
};
