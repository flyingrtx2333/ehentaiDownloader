import DesktopApp from '../DesktopApp'
import './styles.css'

export default function App({ defaultSavePath = 'D:\\' }: { defaultSavePath?: string }) {
  return <DesktopApp defaultSavePath={defaultSavePath} shellClassName="windows-shell" platform="windows" />
}
