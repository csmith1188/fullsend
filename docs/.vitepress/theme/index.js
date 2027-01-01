import DefaultTheme from 'vitepress/theme';
import { defineAsyncComponent } from 'vue';
import 'katex/dist/katex.min.css';
import './custom.css';

import DemoFrame from '../../components/shared/DemoFrame.vue';
import MermaidDiagram from '../../components/shared/MermaidDiagram.vue';

const client = (loader) => defineAsyncComponent(loader);

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('DemoFrame', DemoFrame);
    app.component('MermaidDiagram', MermaidDiagram);
    app.component('TerrainResistanceDemo', client(() => import('../../components/physics/TerrainResistanceDemo.vue')));
    app.component('HillClimbDemo', client(() => import('../../components/physics/HillClimbDemo.vue')));
    app.component('IntegrityDemo', client(() => import('../../components/physics/IntegrityDemo.vue')));
    app.component('SoftCapDemo', client(() => import('../../components/parts/SoftCapDemo.vue')));
    app.component('PartProgressionDemo', client(() => import('../../components/parts/PartProgressionDemo.vue')));
    app.component('DrivetrainDemo', client(() => import('../../components/physics/DrivetrainDemo.vue')));
    app.component('DriftDemo', client(() => import('../../components/physics/DriftDemo.vue')));
    app.component('AirborneDemo', client(() => import('../../components/physics/AirborneDemo.vue')));
    app.component('GrooveDemo', client(() => import('../../components/physics/GrooveDemo.vue')));
    app.component('BoostDemo', client(() => import('../../components/physics/BoostDemo.vue')));
    app.component('AiTablesDemo', client(() => import('../../components/ai/AiTablesDemo.vue')));
    app.component('AiDecisionDemo', client(() => import('../../components/ai/AiDecisionDemo.vue')));
    app.component('FogDemo', client(() => import('../../components/world/FogDemo.vue')));
    app.component('MapChunkDemo', client(() => import('../../components/world/MapChunkDemo.vue')));
  },
};
