import { useEffect } from 'react'

export const PRODUCT_TITLE = 'OCC Training Simulator'

// The browser tab reads "<Page> - OCC Training Simulator" while the page is
// open, and the product name again when it closes.
export function useDocumentTitle(page: string) {
  useEffect(() => {
    document.title = page ? `${page} - ${PRODUCT_TITLE}` : PRODUCT_TITLE

    return () => {
      document.title = PRODUCT_TITLE
    }
  }, [page])
}
