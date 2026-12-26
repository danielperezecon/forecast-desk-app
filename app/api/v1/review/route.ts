import { respond } from '../../handler'
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export async function GET(request: Request) {
  return respond(request, 'read')
}
