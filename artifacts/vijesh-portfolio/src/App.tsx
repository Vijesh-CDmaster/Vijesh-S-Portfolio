import { MotionConfig } from 'framer-motion';

import PortfolioPage from '@/components/PortfolioPage';

function App() {
  // MotionConfig reducedMotion="user" makes every Framer Motion animation in
  // the tree respect prefers-reduced-motion automatically.
  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-[100dvh]">
        <PortfolioPage />
      </div>
    </MotionConfig>
  );
}

export default App;
