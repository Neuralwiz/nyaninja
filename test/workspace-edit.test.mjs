test('workspace_edit_file is unavailable without the atomic workspace coordinator', () => {
  assert.deepEqual(createWorkspaceEditTools({ projectCoordinator: {} }), []);
});
