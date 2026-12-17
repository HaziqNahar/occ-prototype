import { useContext } from 'react'
import type { CSSProperties } from 'react'
import footerAdminIcon from '../assets/toolbar-icons/admin.png'
import footerCardIcon from '../assets/toolbar-icons/card.png'
import footerCommandIcon from '../assets/toolbar-icons/command.png'
import footerComsIcon from '../assets/toolbar-icons/coms.png'
import footerDeviceArrowIcon from '../assets/toolbar-icons/device_arrow.png'
import footerDocumentSearchIcon from '../assets/toolbar-icons/document_search.png'
import footerEcsIcon from '../assets/toolbar-icons/ecs.png'
import footerHelpIcon from '../assets/toolbar-icons/help.png'
import footerLayoutIcon from '../assets/toolbar-icons/layout.png'
import footerMoveArrowsIcon from '../assets/toolbar-icons/move_arrows.png'
import footerNavLayoutLeftIcon from '../assets/toolbar-icons/nav_layout_left.png'
import footerNavLayoutRightIcon from '../assets/toolbar-icons/nav_layout_right.png'
import footerNavWindowLeftIcon from '../assets/toolbar-icons/nav_window_left.png'
import footerNavWindowRightIcon from '../assets/toolbar-icons/nav_window_right.png'
import footerNetworkGearsIcon from '../assets/toolbar-icons/network_gears.png'
import footerPowerIcon from '../assets/toolbar-icons/power.png'
import footerPrinterIcon from '../assets/toolbar-icons/printer.png'
import footerTrafficIcon from '../assets/toolbar-icons/traffic.png'
import footerUtilityIcon from '../assets/toolbar-icons/utility.png'
import footerWindowPairIcon from '../assets/toolbar-icons/window_pair.png'
import footerWindowPanelIcon from '../assets/toolbar-icons/window_panel.png'
import { NOT_IN_SIMULATOR } from '../scadaUnavailable'
import { OperatorNameContext } from './operatorName'

// The SCADA footer keeps the reference layout (OCC-18). What works here: the
// four page and window arrows where the screen handles them (the Line Map),
// and Print, which prints the page. Every other control stays in place,
// disabled, with the reason on hover. None of them shows a pressed state.


type ScadaFooterProps = {
  active: string
  compact?: boolean
  leftMode: string
  // The four arrows (NAV LAYOUT/WINDOW LEFT/RIGHT); without it they are disabled.
  onToolSelect?: (tool: string) => void
  status: string
}

function FooterButton({
  className = '',
  icon,
  label,
  style,
}: {
  className?: string
  icon?: string
  label: string
  style?: CSSProperties
}) {
  return (
    <button className={`scada-dom-button ${className}`} disabled style={style} title={NOT_IN_SIMULATOR} type="button">
      {icon ? (
        <>
          <img alt="" draggable={false} src={icon} />
          <span>{label}</span>
        </>
      ) : label}
    </button>
  )
}

// The footer clock is not shown on the trainee monitors (Haziq, 11 Dec): its
// slot stays, empty, so nothing else in the footer moves.
function FooterClock() {
  return <div aria-hidden="true" className="scada-dom-clock scada-dom-clock--hidden" data-testid="footer-clock-slot" />
}

export default function ScadaFooter({
  compact = false,
  onToolSelect,
}: ScadaFooterProps) {
  const operatorName = useContext(OperatorNameContext)
  const primaryButtons = [
    { icon: footerLayoutIcon, label: 'LAYOUT', tool: 'LAYOUT', width: 108, x: 1 },
    { icon: footerCommandIcon, label: 'COMMAND', tool: 'COMMAND', width: 108, x: 129 },
    { icon: footerPowerIcon, label: 'POWER', tool: 'POWER', width: 108, x: 257 },
    { icon: footerEcsIcon, label: 'E C S', tool: 'E C S', width: 108, x: 385 },
    { icon: footerTrafficIcon, label: 'TRAFFIC', tool: 'TRAFFIC', width: 108, x: 513 },
    { icon: footerComsIcon, label: 'COMS', tool: 'COMS', width: 108, x: 641 },
    { icon: footerUtilityIcon, label: 'UTILITY', tool: 'UTILITY', width: 108, x: 769 },
    { icon: footerAdminIcon, label: 'ADMIN', tool: 'ADMIN', width: 108, x: 897 },
  ]
  const navButtons = [
    { icon: footerNavLayoutLeftIcon, label: 'Previous layout page', tool: 'NAV LAYOUT LEFT', width: 44, x: 1029 },
    { icon: footerNavLayoutRightIcon, label: 'Next layout page', tool: 'NAV LAYOUT RIGHT', width: 47, x: 1073 },
    { icon: footerNavWindowLeftIcon, label: 'Previous window', tool: 'NAV WINDOW LEFT', width: 44, x: 1132 },
    { icon: footerNavWindowRightIcon, label: 'Next window', tool: 'NAV WINDOW RIGHT', width: 47, x: 1176 },
  ]
  const secondaryButtons = [
    { x: 31, w: 58, label: 'Point No.', tone: 'yellow' },
    { x: 96, w: 58, label: 'Track No.', tone: 'yellow' },
    { x: 165, w: 60, label: 'FB No.', tone: 'neutral' },
    { x: 236, w: 62, label: 'Signal No.', tone: 'yellow' },
    { x: 305, w: 60, label: 'Car', tone: 'neutral' },
    { x: 367, w: 84, label: 'NorthBound', tone: 'yellow' },
    { x: 451, w: 83, label: 'SouthBound', tone: 'yellow' },
  ]
  const iconButtons = [
    { icon: footerMoveArrowsIcon, label: 'Move view', tool: 'MOVE', x: 550 },
    { icon: footerDocumentSearchIcon, label: 'Search document', tool: 'DOCUMENT SEARCH', x: 596 },
    { icon: footerWindowPairIcon, label: 'Open sheet', tool: 'SHEET', x: 642 },
    { icon: footerWindowPanelIcon, label: 'Open panel', tool: 'PANEL', x: 688 },
    { icon: footerNetworkGearsIcon, label: 'Comms tools', tool: 'COMMS TOOLS', x: 746 },
    { icon: footerCardIcon, label: 'Card', tool: 'CARD', x: 792 },
    { icon: footerDeviceArrowIcon, label: 'Device control', tool: 'DEVICE', x: 1073 },
  ]

  return (
    <div className={`scada-dom-footer${compact ? ' scada-dom-footer--compact' : ''}`}>
      {!compact && primaryButtons.map((button) => (
        <FooterButton
          className="line-map-footer-primary-button"
          icon={button.icon}
          key={button.tool}
          label={button.label}
          style={{ left: button.x, top: 8, width: button.width }}
        />
      ))}
      {!compact && (
        <>
          <div className="line-map-footer-nav-row">
            {navButtons.map((button) => (
              <button
                aria-label={button.label}
                disabled={!onToolSelect}
                key={button.tool}
                onClick={() => onToolSelect?.(button.tool)}
                style={{ left: button.x, width: button.width }}
                title={onToolSelect ? button.label : `${button.label}: ${NOT_IN_SIMULATOR.toLowerCase()}`}
                type="button"
              >
                <img alt="" draggable={false} src={button.icon} />
              </button>
            ))}
          </div>
          <button
            aria-label="Help"
            className="line-map-footer-help-button"
            disabled
            title={`Help: ${NOT_IN_SIMULATOR.toLowerCase()}`}
            type="button"
          >
            <img alt="" draggable={false} src={footerHelpIcon} />
          </button>
        </>
      )}
      {secondaryButtons.map((button) => (
        <FooterButton
          className={[
            'scada-dom-footer-mode-button',
            `scada-dom-footer-mode-button--${button.tone}`,
            (button.label === 'NorthBound' || button.label === 'SouthBound' ? 'scada-dom-footer-speed-button' : ''),
          ].filter(Boolean).join(' ')}
          key={button.label}
          label={button.label}
          style={{ left: button.x, top: 54, width: button.w }}
        />
      ))}
      <div className="scada-dom-footer-speed-label">Temporary Speed Restriction</div>
      <div className="line-map-footer-icon-row" style={compact ? { top: 6 } : undefined}>
        {iconButtons.map((item) => (
          <button
            aria-label={item.label}
            disabled
            key={item.tool}
            style={{ left: item.x }}
            title={`${item.label}: ${NOT_IN_SIMULATOR.toLowerCase()}`}
            type="button"
          >
            <img alt="" draggable={false} src={item.icon} />
          </button>
        ))}
      </div>
      <button
        aria-label="Print"
        className="line-map-footer-print"
        onClick={() => window.print()}
        style={compact ? { top: 7 } : undefined}
        title="Print"
        type="button"
      >
        <img alt="" draggable={false} src={footerPrinterIcon} />
      </button>
      <div className="scada-dom-footer-status">
        <span className="scada-dom-footer-operator">{operatorName.toUpperCase() || ' '}</span>
        <span>[ TSR1 ] @ OCC</span>
      </div>
      <FooterClock />
    </div>
  )
}
