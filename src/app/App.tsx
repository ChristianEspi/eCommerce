import { RouterProvider } from 'react-router-dom'
import { Providers } from './Providers'
import type { createAppRouter } from './routes'

export function App({ router }: { router: ReturnType<typeof createAppRouter> }) {
  return (
    <Providers>
      <RouterProvider router={router} />
    </Providers>
  )
}
