import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResponseFooter } from './ResponseFooter'
import type { ChatResponse } from '../types/api'

const response = { request_id: 'r1', status: 'SUCCESS', strategy: 'rag', answer: { direct_answer: 'x' }, data: { columns: [], rows: [], row_count: 0 } } as unknown as ChatResponse

describe('ResponseFooter', () => {
  afterEach(cleanup)

  it('saves a document answer as a PDF from its footer', () => {
    const onDownloadPdf = vi.fn()
    render(<ResponseFooter response={response} hideTelemetry onDownloadPdf={onDownloadPdf} />)
    fireEvent.click(screen.getByTestId('answer-download-pdf'))
    expect(onDownloadPdf).toHaveBeenCalledTimes(1)
  })

  it('has no PDF action when the answer is saved from its workspace', () => {
    render(<ResponseFooter response={response} hideTelemetry />)
    expect(screen.queryByTestId('answer-download-pdf')).toBeNull()
  })
})
