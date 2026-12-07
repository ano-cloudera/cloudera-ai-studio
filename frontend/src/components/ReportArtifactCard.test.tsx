import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReportArtifactCard } from './ReportArtifactCard'

describe('ReportArtifactCard', () => {
  afterEach(cleanup)

  it('offers the report as a PDF beside the card when it can be saved', () => {
    const onOpen = vi.fn()
    const onDownload = vi.fn()
    render(<ReportArtifactCard title="Ringkasan untuk Kepala SIU" subtitle="Analysis Workspace" onOpen={onOpen} onDownload={onDownload} />)
    fireEvent.click(screen.getByTestId('report-download-pdf'))
    expect(onDownload).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('shows only the card when there is nothing to save', () => {
    render(<ReportArtifactCard title="x" subtitle="y" onOpen={() => undefined} />)
    expect(screen.queryByTestId('report-download-pdf')).toBeNull()
  })
})
