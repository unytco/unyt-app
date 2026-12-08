use hdi::prelude::*;

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, SerializedBytes, Default)]
pub enum PermissionSpace {
    // this will give the global setting editors permission to edit or update the entry
    Global(Option<ActionHash>),
    // this will give the lane setting editors permission to edit or update the entry
    Lane(Option<ActionHash>),
    // The default permission is to allow only the creator of the entry to edit or update the entry
    #[default]
    Default,
}

impl PermissionSpace {
    pub fn is_global(&self) -> bool {
        matches!(self, PermissionSpace::Global(_))
    }
    pub fn is_lane(&self) -> bool {
        matches!(self, PermissionSpace::Lane(_))
    }
}
