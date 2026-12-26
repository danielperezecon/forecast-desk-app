import { respond } from '../../handler'
export const runtime = 'nodejs'
export async function POST(request: Request) {
  return respond(request, 'change')
}
