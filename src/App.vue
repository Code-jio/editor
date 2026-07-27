<script setup lang="ts">
import { APP_TITLE } from './appMeta'
</script>

<template>
  <main
    class="scaffold"
    aria-labelledby="app-title"
  >
    <p class="scaffold__eyebrow">
      LOCAL 3D WORKSPACE
    </p>
    <h1 id="app-title">
      {{ APP_TITLE }}
    </h1>
    <p>
      工程骨架已就绪，模型编辑工作台正在装配。
    </p>
  </main>
</template>

<style>
:root {
  color: #d8e1ea;
  background: #0b0f14;
  font-family: 'IBM Plex Sans', sans-serif;
}

* {
  box-sizing: border-box;
}

body {
  min-width: 320px;
  min-height: 100vh;
  margin: 0;
}

.scaffold {
  display: grid;
  min-height: 100vh;
  place-content: center;
  padding: 32px;
  background:
    linear-gradient(rgb(255 255 255 / 2%) 1px, transparent 1px),
    linear-gradient(90deg, rgb(255 255 255 / 2%) 1px, transparent 1px),
    #0b0f14;
  background-size: 32px 32px;
  text-align: center;
}

.scaffold__eyebrow {
  color: #38bdf8;
  font-family: 'IBM Plex Mono', monospace;
  font-size: 12px;
  letter-spacing: 0.16em;
}

.scaffold h1 {
  margin: 8px 0;
  font-size: clamp(28px, 5vw, 56px);
  font-weight: 500;
}

.scaffold p:last-child {
  color: #8fa0b2;
}
</style>
