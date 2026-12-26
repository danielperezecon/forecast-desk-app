export function reference(response:Response) {
  const id = response.headers.get('x-correlation-id')
  return id && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) ? ` Support reference: ${id}` : ''
}

export function problem(status:number) {
  if (status===504) return 'Request timed out.'
  if (status===429) return 'Too many requests. Wait a minute.'
  if (status>=500) return 'Temporarily unavailable.'
  if ([401,403,404].includes(status)) return 'Access denied. Refresh to check your sign-in and permissions.'
  if (status===409) return 'Details changed. Refresh before continuing.'
  return 'Request declined. Check your input.'
}
