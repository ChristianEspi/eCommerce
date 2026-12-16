import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App'
import { createAppRouter } from './app/routes'
import { resolveDomainStore } from './features/storefront/resolveDomainStore'
import { setDomainStore } from './features/storefront/storeHref'

const container = document.getElementById('root')
if (!container) throw new Error('No se encontró el nodo #root')

// En el dominio propio de un comercio la tienda es el sitio: se resuelve antes
// de montar el router para que la raíz no salte a `/s/:slug`.
void resolveDomainStore().then((domainSlug) => {
  setDomainStore(domainSlug)
  createRoot(container).render(
    <StrictMode>
      <App router={createAppRouter(domainSlug)} />
    </StrictMode>,
  )
})
