import { defineConfig } from '@theweave/cli';

export default defineConfig({
  toolCurations: [
    {
      url: 'https://raw.githubusercontent.com/lightningrodlabs/weave-tool-curation/refs/heads/test-0.14/0.14/lists/curations-0.14.json',
      useLists: ['default'],
    },
  ],
  groups: [
    {
      name: 'Lightning Rod Labs',
      networkSeed: '098rc1m-09384u-crm-29384u-cmkj',
      icon: {
        type: 'filesystem',
        path: './weave_dev/lrl-icon.png',
      },
      creatingAgent: {
        agentIdx: 1,
        agentProfile: {
          nickname: 'Zippy',
          avatar: {
            type: 'filesystem',
            path: './weave_dev/zippy.jpg',
          },
        },
      },
      joiningAgents: [
        {
          agentIdx: 2,
          agentProfile: {
            nickname: 'Zerbina',
            avatar: {
              type: 'filesystem',
              path: './weave_dev/zerbina.jpg',
            },
          },
        },
      ],
      applets: [
        {
          name: 'Unyt',
          instanceName: 'Unyt',
          registeringAgent: 1,
          joiningAgents: [2],
        },
        // {
        //   name: 'Unyt Hot Reload',
        //   instanceName: 'Unyt Hot Reload',
        //   registeringAgent: 1,
        //   joiningAgents: [2],
        // },
      ],
    },
  ],
  applets: [
      {
        name: 'Unyt',
        subtitle: 'Unyt',
        description: 'mutual credit currency FTW!',
        icon: {
          type: 'filesystem',
          path: './weave_dev/icon.png',
        },
        source: {
          type: 'filesystem',
          path: './workdir/unyt.webhapp',
        },
      },
      // {
      //   name: 'Unyt Hot Reload',
      //   subtitle: 'Unyt',
      //   description: 'task it it!',
      //   icon: {
      //     type: 'filesystem',
      //     path: './weave_dev/logo.png',
      //   },
      //   source: {
      //     type: 'localhost',
      //     happPath: './workdir/unyt.happ',
      //     uiPort: 1420,
      //   },
      // },
  ],
});
