import React from 'react';
import type { LibraryGameItem, ModelMode } from '@vitrine/core';
import { PrimaryPureStage } from './PrimaryPureStage';
import { AuxiliaryScreen } from './AuxiliaryScreen';

interface DualScreenViewProps {
  mode: 'simulated' | 'primary' | 'auxiliary';
  game: LibraryGameItem;
  modelMode: ModelMode;
  manualPage: number;
  onSelectGame: (gameId: string) => void;
  onToggleModelMode: () => void;
  onChangeManualPage: (page: number) => void;
  onTriggerLaunch: (gameId: string, releaseId?: string) => void;
  onExitDual?: () => void;
  onOpenExternalAux?: () => void;
}

/**
 * 安卓双屏视图容器：
 * - simulated: 单屏上下分屏模拟器（上屏 58% 纯净 3D 展陈 + 铰链 + 下屏 42% 触控控制台）
 * - primary:   物理双屏上屏独占模式
 * - auxiliary: 物理双屏下屏独占模式 (?screen=auxiliary)
 */
export const DualScreenView: React.FC<DualScreenViewProps> = ({
  mode,
  game,
  modelMode,
  manualPage,
  onSelectGame,
  onToggleModelMode,
  onChangeManualPage,
  onTriggerLaunch,
  onExitDual,
  onOpenExternalAux,
}) => {
  if (mode === 'primary') {
    return (
      <PrimaryPureStage
        game={game}
        modelMode={modelMode}
        onToggleModelMode={onToggleModelMode}
        onExitDual={onExitDual}
        badgeText="物理上屏 · 16:9 纯净 3D 展陈大幕"
      />
    );
  }

  if (mode === 'auxiliary') {
    return (
      <AuxiliaryScreen
        selectedGame={game}
        modelMode={modelMode}
        manualPage={manualPage}
        isStandaloneAux={true}
        onSelectGame={onSelectGame}
        onToggleModelMode={onToggleModelMode}
        onChangeManualPage={onChangeManualPage}
        onTriggerLaunch={onTriggerLaunch}
      />
    );
  }

  return (
    <div className="ds-sim-container">
      <div className="ds-sim-top">
        <PrimaryPureStage
          game={game}
          modelMode={modelMode}
          onToggleModelMode={onToggleModelMode}
          onExitDual={onExitDual}
          badgeText="RP Duo 上屏模拟器 · 16:9 纯净 3D 大幕"
        />
      </div>

      <div className="ds-hinge">
        <div className="ds-hinge-bar" />
      </div>

      <div className="ds-sim-bottom">
        <AuxiliaryScreen
          selectedGame={game}
          modelMode={modelMode}
          manualPage={manualPage}
          onSelectGame={onSelectGame}
          onToggleModelMode={onToggleModelMode}
          onChangeManualPage={onChangeManualPage}
          onTriggerLaunch={onTriggerLaunch}
          onExitDual={onExitDual}
          onOpenExternalAux={onOpenExternalAux}
        />
      </div>
    </div>
  );
};
