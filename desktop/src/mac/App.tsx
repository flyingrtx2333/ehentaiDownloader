import DesktopApp from '../DesktopApp'
import './styles.css'

export default function MacApp() {
  return <DesktopApp defaultSavePath="" shellClassName="mac-shell" useSystemDownloadDir />
}
